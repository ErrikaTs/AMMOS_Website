/**
 * Cloudflare Pages Function — POST /api/contact
 * Handles AMMOS Support & Account Deletion form submissions:
 * - Strict CORS & Origin verification
 * - Input validation & HTML escaping
 * - Cloudflare Turnstile verification
 * - Dual email delivery via Resend REST API (Internal Admin Notification + User Confirmation)
 */

const ALLOWED_EXACT_ORIGINS = new Set([
  'https://ammosapp.com',
  'https://www.ammosapp.com',
  'https://ammos-website.pages.dev',
]);

function isAllowedOrigin(origin) {
  if (!origin) return false;
  if (ALLOWED_EXACT_ORIGINS.has(origin)) return true;
  try {
    const url = new URL(origin);
    return (
      url.protocol === 'https:' &&
      url.hostname.endsWith('.ammos-website.pages.dev')
    );
  } catch {
    return false;
  }
}

function getCorsHeaders(origin) {
  const allowedOrigin = isAllowedOrigin(origin) ? origin : 'https://ammosapp.com';
  return {
    'Access-Control-Allow-Origin': allowedOrigin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
  };
}

function jsonResponse(body, status = 200, origin = '') {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...getCorsHeaders(origin),
    },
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

function isValidEmail(email) {
  if (!email || typeof email !== 'string') return false;
  const trimmed = email.trim();
  if (trimmed.length > 254) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed);
}

export async function onRequestOptions(context) {
  const origin = context.request.headers.get('Origin') || '';
  if (!isAllowedOrigin(origin)) {
    return jsonResponse({ ok: false, error: 'Forbidden origin.' }, 403, origin);
  }
  return new Response(null, {
    status: 204,
    headers: getCorsHeaders(origin),
  });
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const origin = request.headers.get('Origin') || '';

  if (!isAllowedOrigin(origin)) {
    return jsonResponse(
      { ok: false, error: 'Unauthorized request origin.' },
      403,
      origin
    );
  }

  let payload;
  try {
    payload = await request.json();
  } catch {
    return jsonResponse(
      { ok: false, error: 'Invalid JSON request body.' },
      400,
      origin
    );
  }

  const formType = String(payload.formType || '').trim().toLowerCase();
  const turnstileToken = String(payload.turnstileToken || '').trim();
  const name = String(payload.name || payload.full_name || '').trim();
  const email = String(payload.email || '').trim();
  const role = String(payload.role || '').trim();
  const topic = String(payload.topic || '').trim();
  const message = String(payload.message || '').trim();
  const deletionType = String(payload.deletion_type || '').trim();
  const notes = String(payload.notes || payload.note || '').trim();

  if (formType !== 'support' && formType !== 'deletion') {
    return jsonResponse(
      { ok: false, error: 'Invalid form type specified.' },
      400,
      origin
    );
  }

  if (!isValidEmail(email)) {
    return jsonResponse(
      { ok: false, error: 'Please provide a valid email address.' },
      400,
      origin
    );
  }

  if (formType === 'support' && !message) {
    return jsonResponse(
      { ok: false, error: 'Please enter a message for our support team.' },
      400,
      origin
    );
  }

  if (formType === 'deletion' && !deletionType) {
    return jsonResponse(
      { ok: false, error: 'Please select a deletion request type.' },
      400,
      origin
    );
  }

  if (!turnstileToken) {
    return jsonResponse(
      { ok: false, error: 'Security verification failed. Please try again.' },
      403,
      origin
    );
  }

  if (!env.TURNSTILE_SECRET_KEY) {
    return jsonResponse(
      { ok: false, error: 'Server security configuration missing.' },
      500,
      origin
    );
  }

  // Verify Cloudflare Turnstile Token
  const clientIp = request.headers.get('CF-Connecting-IP') || '';
  const turnstileForm = new URLSearchParams();
  turnstileForm.append('secret', env.TURNSTILE_SECRET_KEY);
  turnstileForm.append('response', turnstileToken);
  if (clientIp) {
    turnstileForm.append('remoteip', clientIp);
  }

  try {
    const verifyRes = await fetch(
      'https://challenges.cloudflare.com/turnstile/v0/siteverify',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: turnstileForm.toString(),
      }
    );
    const verifyData = await verifyRes.json();
    if (!verifyData.success) {
      return jsonResponse(
        { ok: false, error: 'Security verification failed. Please try again.' },
        403,
        origin
      );
    }
  } catch {
    return jsonResponse(
      { ok: false, error: 'Security verification failed. Please try again.' },
      403,
      origin
    );
  }

  if (!env.RESEND_API_KEY) {
    return jsonResponse(
      { ok: false, error: 'Unable to deliver message right now.' },
      502,
      origin
    );
  }

  const refId = generateReferenceId();
  const timestampUtc = new Date().toISOString();

  // Escape all user-supplied strings before building HTML
  const safeRefId = escapeHtml(refId);
  const safeTimestamp = escapeHtml(timestampUtc);
  const safeFormType = escapeHtml(
    formType === 'deletion' ? 'Account & Data Deletion Request' : 'Support Inquiry'
  );
  const safeName = escapeHtml(name || 'Not provided');
  const safeEmail = escapeHtml(email);
  const safeRole = escapeHtml(role || 'Not specified');
  const safeTopic = escapeHtml(topic || 'New Inquiry');
  const safeMessage = escapeHtml(message).replace(/\r?\n/g, '<br />');
  const safeDeletionType = escapeHtml(deletionType || 'Not specified');
  const safeNotes = escapeHtml(notes || 'None provided').replace(/\r?\n/g, '<br />');

  const adminSubject =
    formType === 'deletion'
      ? `[AMMOS Deletion #${refId}] Account & Data Deletion Request`
      : `[AMMOS Support #${refId}] ${topic || 'New Inquiry'}`;

  const tableRowsHtml =
    formType === 'deletion'
      ? `
        <tr>
          <td style="padding:12px 16px;border-bottom:1px solid #E2E8F0;font-weight:700;color:#0F172A;width:36%;background:#F1FAF8;">Reference ID</td>
          <td style="padding:12px 16px;border-bottom:1px solid #E2E8F0;color:#0F8A79;font-weight:700;">#${safeRefId}</td>
        </tr>
        <tr>
          <td style="padding:12px 16px;border-bottom:1px solid #E2E8F0;font-weight:700;color:#0F172A;background:#F1FAF8;">Timestamp (UTC)</td>
          <td style="padding:12px 16px;border-bottom:1px solid #E2E8F0;color:#475569;">${safeTimestamp}</td>
        </tr>
        <tr>
          <td style="padding:12px 16px;border-bottom:1px solid #E2E8F0;font-weight:700;color:#0F172A;background:#F1FAF8;">Form Type</td>
          <td style="padding:12px 16px;border-bottom:1px solid #E2E8F0;color:#0F172A;">${safeFormType}</td>
        </tr>
        <tr>
          <td style="padding:12px 16px;border-bottom:1px solid #E2E8F0;font-weight:700;color:#0F172A;background:#F1FAF8;">Registered Email</td>
          <td style="padding:12px 16px;border-bottom:1px solid #E2E8F0;color:#0F172A;"><a href="mailto:${safeEmail}" style="color:#0F8A79;text-decoration:none;">${safeEmail}</a></td>
        </tr>
        <tr>
          <td style="padding:12px 16px;border-bottom:1px solid #E2E8F0;font-weight:700;color:#0F172A;background:#F1FAF8;">Account Role</td>
          <td style="padding:12px 16px;border-bottom:1px solid #E2E8F0;color:#0F172A;">${safeRole}</td>
        </tr>
        <tr>
          <td style="padding:12px 16px;border-bottom:1px solid #E2E8F0;font-weight:700;color:#0F172A;background:#F1FAF8;">Deletion Request Type</td>
          <td style="padding:12px 16px;border-bottom:1px solid #E2E8F0;color:#0F172A;font-weight:600;">${safeDeletionType}</td>
        </tr>
        <tr>
          <td style="padding:12px 16px;font-weight:700;color:#0F172A;background:#F1FAF8;vertical-align:top;">Verification Notes</td>
          <td style="padding:12px 16px;color:#0F172A;line-height:1.6;">${safeNotes}</td>
        </tr>
      `
      : `
        <tr>
          <td style="padding:12px 16px;border-bottom:1px solid #E2E8F0;font-weight:700;color:#0F172A;width:36%;background:#F1FAF8;">Reference ID</td>
          <td style="padding:12px 16px;border-bottom:1px solid #E2E8F0;color:#0F8A79;font-weight:700;">#${safeRefId}</td>
        </tr>
        <tr>
          <td style="padding:12px 16px;border-bottom:1px solid #E2E8F0;font-weight:700;color:#0F172A;background:#F1FAF8;">Timestamp (UTC)</td>
          <td style="padding:12px 16px;border-bottom:1px solid #E2E8F0;color:#475569;">${safeTimestamp}</td>
        </tr>
        <tr>
          <td style="padding:12px 16px;border-bottom:1px solid #E2E8F0;font-weight:700;color:#0F172A;background:#F1FAF8;">Form Type</td>
          <td style="padding:12px 16px;border-bottom:1px solid #E2E8F0;color:#0F172A;">${safeFormType}</td>
        </tr>
        <tr>
          <td style="padding:12px 16px;border-bottom:1px solid #E2E8F0;font-weight:700;color:#0F172A;background:#F1FAF8;">Full Name</td>
          <td style="padding:12px 16px;border-bottom:1px solid #E2E8F0;color:#0F172A;">${safeName}</td>
        </tr>
        <tr>
          <td style="padding:12px 16px;border-bottom:1px solid #E2E8F0;font-weight:700;color:#0F172A;background:#F1FAF8;">Email Address</td>
          <td style="padding:12px 16px;border-bottom:1px solid #E2E8F0;color:#0F172A;"><a href="mailto:${safeEmail}" style="color:#0F8A79;text-decoration:none;">${safeEmail}</a></td>
        </tr>
        <tr>
          <td style="padding:12px 16px;border-bottom:1px solid #E2E8F0;font-weight:700;color:#0F172A;background:#F1FAF8;">Role in AMMOS</td>
          <td style="padding:12px 16px;border-bottom:1px solid #E2E8F0;color:#0F172A;">${safeRole}</td>
        </tr>
        <tr>
          <td style="padding:12px 16px;border-bottom:1px solid #E2E8F0;font-weight:700;color:#0F172A;background:#F1FAF8;">Topic</td>
          <td style="padding:12px 16px;border-bottom:1px solid #E2E8F0;color:#0F172A;font-weight:600;">${safeTopic}</td>
        </tr>
        <tr>
          <td style="padding:12px 16px;font-weight:700;color:#0F172A;background:#F1FAF8;vertical-align:top;">Message</td>
          <td style="padding:12px 16px;color:#0F172A;line-height:1.6;">${safeMessage}</td>
        </tr>
      `;

  const adminHtml = `
    <!DOCTYPE html>
    <html lang="en">
    <body style="margin:0;padding:24px;background-color:#F2F4F8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0F172A;">
      <div style="max-width:640px;margin:0 auto;background:#FFFFFF;border:1px solid #E2E8F0;border-radius:16px;overflow:hidden;">
        <div style="background:#0F8A79;padding:20px 24px;color:#FFFFFF;">
          <div style="font-size:12px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;opacity:0.9;">AMMOS YACHT CREW by BlueEye Luxury LLC</div>
          <h1 style="margin:6px 0 0;font-size:20px;font-weight:800;">${safeFormType} (#${safeRefId})</h1>
        </div>
        <div style="padding:24px;">
          <table style="width:100%;border-collapse:collapse;border:1px solid #E2E8F0;border-radius:12px;overflow:hidden;font-size:14px;">
            <tbody>
              ${tableRowsHtml}
            </tbody>
          </table>
          <p style="margin:18px 0 0;font-size:12px;line-height:1.6;color:#475569;">
            Reply directly to this email to respond to <strong>${safeEmail}</strong>.<br />
            BlueEye Luxury LLC &middot; 1504 Bay Rd, Miami Beach, FL 33139, USA
          </p>
        </div>
      </div>
    </body>
    </html>
  `;

  const greetingName = name ? `Dear ${safeName},` : 'Hello,';
  const confirmationBodyHtml =
    formType === 'deletion'
      ? `
        <p style="margin:0 0 16px;font-size:15px;line-height:1.65;color:#475569;">
          Thank you for contacting <strong>AMMOS YACHT CREW by BlueEye Luxury LLC</strong>. We have received your official <strong>Account &amp; Data Deletion Request</strong> (${safeDeletionType}) for the account associated with <strong>${safeEmail}</strong>.
        </p>
        <p style="margin:0 0 16px;font-size:15px;line-height:1.65;color:#475569;">
          Our Data Protection &amp; Support team will verify and permanently process your deletion request within <strong>7 business days</strong> (excluding only transaction records required to be retained by applicable tax laws).
        </p>
      `
      : `
        <p style="margin:0 0 16px;font-size:15px;line-height:1.65;color:#475569;">
          Thank you for reaching out to <strong>AMMOS YACHT CREW by BlueEye Luxury LLC</strong> regarding <strong>${safeTopic}</strong>. Your inquiry has been logged and assigned to our maritime support desk.
        </p>
        <p style="margin:0 0 16px;font-size:15px;line-height:1.65;color:#475569;">
          A member of our team will review your message and reply within <strong>24 hours</strong>.
        </p>
      `;

  const userHtml = `
    <!DOCTYPE html>
    <html lang="en">
    <body style="margin:0;padding:24px;background-color:#F2F4F8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0F172A;">
      <div style="max-width:600px;margin:0 auto;background:#FFFFFF;border:1px solid #E2E8F0;border-radius:16px;overflow:hidden;">
        <div style="background:#0F8A79;padding:24px;color:#FFFFFF;">
          <div style="font-size:12px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;opacity:0.9;">AMMOS YACHT CREW &middot; BlueEye Luxury LLC</div>
          <h1 style="margin:6px 0 0;font-size:22px;font-weight:800;">We Received Your Request</h1>
        </div>
        <div style="padding:28px 24px;">
          <p style="margin:0 0 16px;font-size:16px;font-weight:700;color:#0F172A;">${greetingName}</p>
          ${confirmationBodyHtml}
          <div style="margin:22px 0;padding:16px 18px;background:#F1FAF8;border:1px solid #0F8A79;border-radius:12px;">
            <div style="font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:0.05em;color:#0F8A79;">Your Reference ID</div>
            <div style="margin-top:4px;font-size:20px;font-weight:800;color:#0F172A;">#${safeRefId}</div>
            <div style="margin-top:4px;font-size:12px;color:#475569;">Submitted: ${safeTimestamp}</div>
          </div>
          <p style="margin:0 0 16px;font-size:14px;line-height:1.6;color:#475569;">
            If you would like to add any additional information, you can reply directly to this email or write to us at <a href="mailto:support@ammosapp.com" style="color:#0F8A79;font-weight:600;text-decoration:none;">support@ammosapp.com</a> quoting Reference ID <strong>#${safeRefId}</strong>.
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

  // 1. Send Internal Notification Email to support@ammosapp.com
  try {
    const adminEmailRes = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: 'AMMOS YACHT CREW <noreply@mail.ammosapp.com>',
        to: ['support@ammosapp.com'],
        reply_to: email,
        subject: adminSubject,
        html: adminHtml,
      }),
    });

    if (!adminEmailRes.ok) {
      return jsonResponse(
        { ok: false, error: 'Unable to deliver message right now.' },
        502,
        origin
      );
    }
  } catch {
    return jsonResponse(
      { ok: false, error: 'Unable to deliver message right now.' },
      502,
      origin
    );
  }

  // 2. Send Automatic Confirmation Email to User (best-effort; do not fail if admin email succeeded)
  try {
    await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: 'AMMOS YACHT CREW Support <noreply@mail.ammosapp.com>',
        to: [email],
        reply_to: 'support@ammosapp.com',
        subject: `We received your AMMOS request (#${refId})`,
        html: userHtml,
      }),
    });
  } catch {
    // Non-fatal if user confirmation email fails after internal notification succeeded
  }

  return jsonResponse({ ok: true, refId }, 200, origin);
}
