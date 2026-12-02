/**
 * Cloudflare Pages Function — POST /api/app-support
 * Enterprise-grade authenticated support endpoint for the AMMOS mobile app:
 * - Zero Trust Firebase ID Token (RS256 JWT) cryptographic verification via Web Crypto API
 * - Anti-spoofing: sender UID and email extracted strictly from verified Firebase JWT
 * - Strict payload size & input validation + HTML escaping
 * - Dual email delivery via Resend REST API (Admin Notification + User Confirmation)
 */

const FIREBASE_PROJECT_ID = 'ammos-44c2c';
const FIREBASE_ISSUER = `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`;
const GOOGLE_JWKS_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

const MAX_BODY_BYTES = 16 * 1024; // 16 KB DoS guard
const MAX_SUBJECT_LEN = 160;
const MAX_MESSAGE_LEN = 4000;
const MAX_NAME_LEN = 120;

const SECURITY_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: SECURITY_HEADERS,
  });
}

function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function generateReferenceId() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const randomValues = new Uint32Array(6);
  crypto.getRandomValues(randomValues);
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars[randomValues[i] % chars.length];
  }
  return `AM-${code}`;
}

function base64UrlToUint8Array(base64Url) {
  const base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
  const pad = base64.length % 4 === 0 ? '' : '='.repeat(4 - (base64.length % 4));
  const binary = atob(base64 + pad);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function decodeJwtPart(part) {
  const bytes = base64UrlToUint8Array(part);
  return JSON.parse(new TextDecoder().decode(bytes));
}

async function verifyFirebaseIdToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;

  const [headerB64, payloadB64, signatureB64] = parts;
  let header;
  let payload;
  try {
    header = decodeJwtPart(headerB64);
    payload = decodeJwtPart(payloadB64);
  } catch {
    return null;
  }

  if (header.alg !== 'RS256' || !header.kid) return null;

  const nowSec = Math.floor(Date.now() / 1000);
  if (
    payload.iss !== FIREBASE_ISSUER ||
    payload.aud !== FIREBASE_PROJECT_ID ||
    typeof payload.sub !== 'string' ||
    payload.sub.length === 0 ||
    typeof payload.exp !== 'number' ||
    payload.exp <= nowSec ||
    typeof payload.iat !== 'number' ||
    payload.iat > nowSec + 300
  ) {
    return null;
  }

  // Fetch Google's public JWKS (cached at Cloudflare edge for 1 hour)
  const jwksRes = await fetch(GOOGLE_JWKS_URL, {
    cf: { cacheTtl: 3600, cacheEverything: true },
  });
  if (!jwksRes.ok) return null;

  const { keys } = await jwksRes.json();
  const jwk = Array.isArray(keys) ? keys.find((k) => k.kid === header.kid) : null;
  if (!jwk) return null;

  const cryptoKey = await crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['verify']
  );

  const signatureBytes = base64UrlToUint8Array(signatureB64);
  const signedData = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
  const isValid = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    cryptoKey,
    signatureBytes,
    signedData
  );

  if (!isValid) return null;

  return {
    uid: payload.sub,
    email: typeof payload.email === 'string' ? payload.email.trim() : '',
    emailVerified: Boolean(payload.email_verified),
  };
}

export async function onRequestPost(context) {
  const { request, env } = context;

  // 1. Verify Bearer Firebase ID Token
  const authHeader = request.headers.get('Authorization') || '';
  if (!authHeader.startsWith('Bearer ')) {
    return jsonResponse({ ok: false, error: 'Authentication required.' }, 401);
  }

  const idToken = authHeader.slice(7).trim();
  let verifiedUser;
  try {
    verifiedUser = await verifyFirebaseIdToken(idToken);
  } catch {
    verifiedUser = null;
  }

  if (!verifiedUser || !verifiedUser.email) {
    return jsonResponse({ ok: false, error: 'Invalid or expired session.' }, 401);
  }

  // 2. Enforce payload size limit
  const contentLength = Number(request.headers.get('Content-Length') || 0);
  if (contentLength > MAX_BODY_BYTES) {
    return jsonResponse({ ok: false, error: 'Request payload too large.' }, 413);
  }

  let rawText;
  try {
    rawText = await request.text();
    if (rawText.length > MAX_BODY_BYTES) {
      return jsonResponse({ ok: false, error: 'Request payload too large.' }, 413);
    }
  } catch {
    return jsonResponse({ ok: false, error: 'Invalid request body.' }, 400);
  }

  let payload;
  try {
    payload = JSON.parse(rawText);
  } catch {
    return jsonResponse({ ok: false, error: 'Invalid JSON request body.' }, 400);
  }

  // 3. Validate & sanitize inputs
  const subject = String(payload.subject || '')
    .replace(/[\r\n]+/g, ' ')
    .trim();
  const message = String(payload.message || '').trim();
  const name = String(payload.name || '').trim().slice(0, MAX_NAME_LEN);
  const rawRole = String(payload.role || '').trim().toLowerCase();
  const role =
    rawRole === 'captain' ? 'Captain' : rawRole === 'crew' ? 'Crew' : 'Member';
  const ticketId = String(payload.ticketId || '')
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 64);

  if (!subject || subject.length > MAX_SUBJECT_LEN) {
    return jsonResponse(
      { ok: false, error: 'Please provide a valid subject (1–160 characters).' },
      400
    );
  }

  if (!message || message.length > MAX_MESSAGE_LEN) {
    return jsonResponse(
      { ok: false, error: 'Please provide a valid message (1–4000 characters).' },
      400
    );
  }

  if (!env.RESEND_API_KEY) {
    return jsonResponse({ ok: false, error: 'Email service not configured.' }, 502);
  }

  const refId = generateReferenceId();
  const timestampUtc = new Date().toISOString();

  const safeRefId = escapeHtml(refId);
  const safeTimestamp = escapeHtml(timestampUtc);
  const safeUid = escapeHtml(verifiedUser.uid);
  const safeEmail = escapeHtml(verifiedUser.email);
  const safeName = escapeHtml(name || 'Not provided');
  const safeRole = escapeHtml(role);
  const safeSubject = escapeHtml(subject);
  const safeMessage = escapeHtml(message).replace(/\r?\n/g, '<br />');
  const safeTicketId = escapeHtml(ticketId || 'N/A');

  const adminHtml = `
    <!DOCTYPE html>
    <html lang="en">
    <body style="margin:0;padding:24px;background-color:#F2F4F8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0F172A;">
      <div style="max-width:640px;margin:0 auto;background:#FFFFFF;border:1px solid #E2E8F0;border-radius:16px;overflow:hidden;">
        <div style="background:#0F8A79;padding:20px 24px;color:#FFFFFF;">
          <div style="font-size:12px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;opacity:0.9;">AMMOS YACHT CREW &middot; Verified User</div>
          <h1 style="margin:6px 0 0;font-size:20px;font-weight:800;">In-App Support (#${safeRefId})</h1>
        </div>
        <div style="padding:24px;">
          <table style="width:100%;border-collapse:collapse;border:1px solid #E2E8F0;border-radius:12px;overflow:hidden;font-size:14px;">
            <tbody>
              <tr>
                <td style="padding:12px 16px;border-bottom:1px solid #E2E8F0;font-weight:700;color:#0F172A;width:36%;background:#F1FAF8;">Reference ID</td>
                <td style="padding:12px 16px;border-bottom:1px solid #E2E8F0;color:#0F8A79;font-weight:700;">#${safeRefId}</td>
              </tr>
              <tr>
                <td style="padding:12px 16px;border-bottom:1px solid #E2E8F0;font-weight:700;color:#0F172A;background:#F1FAF8;">Timestamp (UTC)</td>
                <td style="padding:12px 16px;border-bottom:1px solid #E2E8F0;color:#475569;">${safeTimestamp}</td>
              </tr>
              <tr>
                <td style="padding:12px 16px;border-bottom:1px solid #E2E8F0;font-weight:700;color:#0F172A;background:#F1FAF8;">Full Name</td>
                <td style="padding:12px 16px;border-bottom:1px solid #E2E8F0;color:#0F172A;">${safeName}</td>
              </tr>
              <tr>
                <td style="padding:12px 16px;border-bottom:1px solid #E2E8F0;font-weight:700;color:#0F172A;background:#F1FAF8;">Verified Email</td>
                <td style="padding:12px 16px;border-bottom:1px solid #E2E8F0;color:#0F172A;"><a href="mailto:${safeEmail}" style="color:#0F8A79;text-decoration:none;">${safeEmail}</a></td>
              </tr>
              <tr>
                <td style="padding:12px 16px;border-bottom:1px solid #E2E8F0;font-weight:700;color:#0F172A;background:#F1FAF8;">Role</td>
                <td style="padding:12px 16px;border-bottom:1px solid #E2E8F0;color:#0F172A;">${safeRole}</td>
              </tr>
              <tr>
                <td style="padding:12px 16px;border-bottom:1px solid #E2E8F0;font-weight:700;color:#0F172A;background:#F1FAF8;">User ID / Ticket</td>
                <td style="padding:12px 16px;border-bottom:1px solid #E2E8F0;color:#475569;font-size:12px;">${safeUid}<br />Ticket: ${safeTicketId}</td>
              </tr>
              <tr>
                <td style="padding:12px 16px;border-bottom:1px solid #E2E8F0;font-weight:700;color:#0F172A;background:#F1FAF8;">Subject</td>
                <td style="padding:12px 16px;border-bottom:1px solid #E2E8F0;color:#0F172A;font-weight:600;">${safeSubject}</td>
              </tr>
              <tr>
                <td style="padding:12px 16px;font-weight:700;color:#0F172A;background:#F1FAF8;vertical-align:top;">Message</td>
                <td style="padding:12px 16px;color:#0F172A;line-height:1.6;">${safeMessage}</td>
              </tr>
            </tbody>
          </table>
          <p style="margin:18px 0 0;font-size:12px;color:#475569;">
            Reply directly to this email to respond to <strong>${safeEmail}</strong>.
          </p>
        </div>
      </div>
    </body>
    </html>
  `;

  const greetingName = name ? `Dear ${safeName},` : 'Hello,';
  const userHtml = `
    <!DOCTYPE html>
    <html lang="en">
    <body style="margin:0;padding:24px;background-color:#F2F4F8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0F172A;">
      <div style="max-width:600px;margin:0 auto;background:#FFFFFF;border:1px solid #E2E8F0;border-radius:16px;overflow:hidden;">
        <div style="background:#0F8A79;padding:24px;color:#FFFFFF;">
          <div style="font-size:12px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;opacity:0.9;">AMMOS YACHT CREW &middot; BlueEye Luxury LLC</div>
          <h1 style="margin:6px 0 0;font-size:22px;font-weight:800;">We Received Your Message</h1>
        </div>
        <div style="padding:28px 24px;">
          <p style="margin:0 0 16px;font-size:16px;font-weight:700;color:#0F172A;">${greetingName}</p>
          <p style="margin:0 0 16px;font-size:15px;line-height:1.65;color:#475569;">
            Thank you for contacting <strong>AMMOS YACHT CREW by BlueEye Luxury LLC</strong> regarding <strong>${safeSubject}</strong>. Your support request has been logged and assigned to our maritime support desk.
          </p>
          <p style="margin:0 0 16px;font-size:15px;line-height:1.65;color:#475569;">
            A member of our team will review your message and reply within <strong>24 hours</strong>.
          </p>
          <div style="margin:22px 0;padding:16px 18px;background:#F1FAF8;border:1px solid #0F8A79;border-radius:12px;">
            <div style="font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:0.05em;color:#0F8A79;">Your Reference ID</div>
            <div style="margin-top:4px;font-size:20px;font-weight:800;color:#0F172A;">#${safeRefId}</div>
            <div style="margin-top:4px;font-size:12px;color:#475569;">Submitted: ${safeTimestamp}</div>
          </div>
          <p style="margin:0 0 16px;font-size:14px;line-height:1.6;color:#475569;">
            If you would like to add anything else, simply reply to this email quoting Reference ID <strong>#${safeRefId}</strong>.
          </p>
          <hr style="border:none;border-top:1px solid #E2E8F0;margin:24px 0;" />
          <p style="margin:0;font-size:12px;line-height:1.65;color:#475569;">
            Warm regards,<br />
            <strong style="color:#0F172A;">AMMOS YACHT CREW Support &middot; BlueEye Luxury LLC</strong><br />
            1504 Bay Rd, Miami Beach, FL 33139, USA<br />
            <a href="mailto:support@ammosapp.com" style="color:#0F8A79;text-decoration:none;">support@ammosapp.com</a> &middot; <a href="https://ammosapp.com" style="color:#0F8A79;text-decoration:none;">ammosapp.com</a>
          </p>
        </div>
      </div>
    </body>
    </html>
  `;

  // 4. Send Internal Notification Email to support@ammosapp.com
  try {
    const adminRes = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: 'AMMOS YACHT CREW App <noreply@mail.ammosapp.com>',
        to: ['support@ammosapp.com'],
        reply_to: verifiedUser.email,
        subject: `[AMMOS App #${refId}] ${subject}`,
        html: adminHtml,
      }),
    });

    if (!adminRes.ok) {
      return jsonResponse({ ok: false, error: 'Unable to deliver message right now.' }, 502);
    }
  } catch {
    return jsonResponse({ ok: false, error: 'Unable to deliver message right now.' }, 502);
  }

  // 5. Send Automatic Confirmation Email to User (best-effort)
  try {
    await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: 'AMMOS YACHT CREW Support <noreply@mail.ammosapp.com>',
        to: [verifiedUser.email],
        reply_to: 'support@ammosapp.com',
        subject: `We received your AMMOS support request (#${refId})`,
        html: userHtml,
      }),
    });
  } catch {
    // Non-fatal if confirmation email fails after internal notification succeeded
  }

  return jsonResponse({ ok: true, refId }, 200);
}