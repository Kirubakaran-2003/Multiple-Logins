import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : process.env.VERCEL
    ? path.join(os.tmpdir(), 'multiple-logins-data')
    : path.resolve(__dirname, '..', 'data');
const SECRET_FILE = path.join(DATA_DIR, '.auth_secret');

function getOrCreateSecret() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    if (fs.existsSync(SECRET_FILE)) {
      return fs.readFileSync(SECRET_FILE, 'utf8').trim();
    }
    const secret = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(SECRET_FILE, secret, { mode: 0o600 });
    return secret;
  } catch {
    return crypto.randomBytes(32).toString('hex');
  }
}

const SERVER_SECRET = process.env.AUTH_SECRET || getOrCreateSecret();

// Known unsafe / blocked domain suffixes or patterns for Safe Browsing demo protection
const BLOCKED_HOST_PATTERNS = [
  /^localhost$/i,
  /\.local$/i,
  /\.internal$/i,
  /^metadata\.google\.internal$/i,
  /^malware\.testing\.google\.test$/i,
  /^phishing\.testing\.test$/i,
];

function ipv4ToInt(ip) {
  return ip.split('.').reduce((acc, octet) => ((acc << 8) + Number(octet)) >>> 0, 0);
}

function isInCidr4(ip, base, maskBits) {
  const mask = maskBits === 0 ? 0 : (~0 << (32 - maskBits)) >>> 0;
  return (ipv4ToInt(ip) & mask) === (ipv4ToInt(base) & mask);
}

export function isPrivateOrReservedIp(ip) {
  if (!ip) return true;

  // Handle IPv4-mapped IPv6 addresses like ::ffff:127.0.0.1
  if (ip.toLowerCase().startsWith('::ffff:')) {
    const mapped = ip.slice(7);
    if (net.isIPv4(mapped)) {
      return isPrivateOrReservedIp(mapped);
    }
  }

  if (net.isIPv4(ip)) {
    const blockedRanges = [
      ['0.0.0.0', 8],       // Current network
      ['10.0.0.0', 8],      // Private RFC1918
      ['100.64.0.0', 10],   // Shared CGNAT
      ['127.0.0.0', 8],     // Loopback
      ['169.254.0.0', 16],  // Link-local / Cloud metadata
      ['172.16.0.0', 12],   // Private RFC1918
      ['192.0.0.0', 24],    // IETF Protocol Assignments
      ['192.0.2.0', 24],    // TEST-NET-1
      ['192.168.0.0', 16],  // Private RFC1918
      ['198.18.0.0', 15],   // Benchmarking
      ['198.51.100.0', 24], // TEST-NET-2
      ['203.0.113.0', 24],  // TEST-NET-3
      ['224.0.0.0', 4],     // Multicast
      ['240.0.0.0', 4],     // Reserved / Broadcast
    ];
    return blockedRanges.some(([base, bits]) => isInCidr4(ip, base, bits));
  }

  if (net.isIPv6(ip)) {
    const norm = ip.toLowerCase();
    if (norm === '::' || norm === '::1') return true;
    if (norm.startsWith('fc') || norm.startsWith('fd')) return true; // Unique local fc00::/7
    if (norm.startsWith('fe8') || norm.startsWith('fe9') || norm.startsWith('fea') || norm.startsWith('feb')) {
      return true; // Link-local fe80::/10
    }
    if (norm.startsWith('ff')) return true; // Multicast ff00::/8
    return false;
  }

  return true;
}

export async function validateExternalUrl(rawUrl, { safeBrowsing = true } = {}) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Invalid URL format.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Blocked protocol "${parsed.protocol}". Only HTTP and HTTPS are allowed.`);
  }

  if (parsed.username || parsed.password) {
    throw new Error('URLs containing embedded credentials are blocked for security.');
  }

  const ALLOWED_PORTS = new Set(['', '80', '443', '8080', '8443']);
  if (!ALLOWED_PORTS.has(parsed.port)) {
    throw new Error(`Port ${parsed.port} is blocked for security. Only standard web ports are allowed.`);
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, '');
  if (!hostname) {
    throw new Error('URL hostname is missing.');
  }

  if (safeBrowsing && BLOCKED_HOST_PATTERNS.some((pattern) => pattern.test(hostname))) {
    throw new Error(`Safe Browsing blocked access to "${hostname}".`);
  }

  // Direct IP check
  if (net.isIP(hostname)) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new Error(`Access to private or local IP (${hostname}) is blocked for security.`);
    }
    return parsed;
  }

  // DNS resolution SSRF check
  let records;
  try {
    records = await dns.lookup(hostname, { all: true });
  } catch {
    throw new Error(`Could not resolve domain "${hostname}".`);
  }

  if (!records || records.length === 0) {
    throw new Error(`No DNS records found for "${hostname}".`);
  }

  for (const record of records) {
    if (isPrivateOrReservedIp(record.address)) {
      throw new Error(`Domain "${hostname}" resolved to restricted IP (${record.address}).`);
    }
  }

  return parsed;
}

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, originalHash] = stored.split(':');
  const candidate = crypto.scryptSync(String(password), salt, 64);
  const originalBuf = Buffer.from(originalHash, 'hex');
  if (candidate.length !== originalBuf.length) return false;
  return crypto.timingSafeEqual(candidate, originalBuf);
}

export function signSessionToken(payload, ttlSeconds = 60 * 60 * 24 * 7) {
  const data = {
    ...payload,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const encoded = Buffer.from(JSON.stringify(data)).toString('base64url');
  const sig = crypto.createHmac('sha256', SERVER_SECRET).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifySessionToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const [encoded, sig] = token.split('.');
  const expectedSig = crypto.createHmac('sha256', SERVER_SECRET).update(encoded).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (payload.exp && payload.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

export function createRateLimiter({ windowMs = 60_000, max = 180, maxEntries = 2000 } = {}) {
  const hits = new Map();

  // Periodic cleanup every minute
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of hits.entries()) {
      if (entry.resetAt <= now) hits.delete(key);
    }
  }, windowMs);
  timer.unref?.();

  return (req, res, next) => {
    const ip = req.ip || req.socket?.remoteAddress || 'local';
    const now = Date.now();
    let entry = hits.get(ip);
    if (!entry || entry.resetAt <= now) {
      if (hits.size >= maxEntries) {
        const oldestKey = hits.keys().next().value;
        if (oldestKey !== undefined) hits.delete(oldestKey);
      }
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(ip, entry);
    }
    entry.count += 1;
    if (entry.count > max) {
      return res.status(429).json({ error: 'Too many requests. Please slow down.' });
    }
    return next();
  };
}

export function isDangerousFileExtension(filename = '') {
  return /\.(exe|bat|cmd|com|msi|ps1|vbs|vbe|js|jse|wsf|scr|pif|reg|hta)$/i.test(
    String(filename).trim()
  );
}

export function analyzeUrlSafety(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    const warnings = [];
    if (parsed.protocol !== 'https:') warnings.push('Not using HTTPS encryption');
    if (parsed.hostname.includes('xn--')) warnings.push('Internationalized (Punycode) domain detected');
    if (net.isIP(parsed.hostname.replace(/^\[|\]$/g, ''))) {
      warnings.push('Direct IP address instead of domain name');
    }
    return {
      isHttps: parsed.protocol === 'https:',
      hostname: parsed.hostname,
      warnings,
      safe: warnings.length === 0,
    };
  } catch {
    return { isHttps: false, hostname: '', warnings: ['Invalid URL'], safe: false };
  }
}

export function securityHeadersMiddleware(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  next();
}
