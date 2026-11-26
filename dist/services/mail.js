"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.sendPasswordResetOtpEmail = sendPasswordResetOtpEmail;
exports.sendWelcomeStaffCredentialsEmail = sendWelcomeStaffCredentialsEmail;
const nodemailer_1 = __importDefault(require("nodemailer"));
const SMTP_HOST = process.env.SMTP_HOST;
const SMTP_PORT = Number(process.env.SMTP_PORT) || 587;
const SMTP_USER = process.env.SMTP_USER;
const SMTP_PASS = process.env.SMTP_PASS;
const EMAIL_FROM = process.env.EMAIL_FROM || '"Moldins ERP Security" <no-reply@moldins.com>';
let transporter = null;
if (SMTP_HOST && SMTP_USER && SMTP_PASS) {
    transporter = nodemailer_1.default.createTransport({
        host: SMTP_HOST,
        port: SMTP_PORT,
        secure: SMTP_PORT === 465,
        auth: {
            user: SMTP_USER,
            pass: SMTP_PASS,
        },
    });
}
/**
 * Send 6-digit OTP email for password reset
 */
async function sendPasswordResetOtpEmail(toEmail, userName, otp) {
    const subject = `[Moldins ERP] Your Password Reset OTP: ${otp}`;
    const html = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f8fafc; color: #0f172a; margin: 0; padding: 20px; }
    .card { max-width: 500px; margin: 0 auto; background: #ffffff; border-radius: 16px; border: 1px solid #e2e8f0; overflow: hidden; box-shadow: 0 4px 12px rgba(15, 23, 42, 0.05); }
    .header { background: linear-gradient(135deg, #1e3a8a 0%, #1d4ed8 100%); color: #ffffff; padding: 28px 24px; text-align: center; }
    .header h1 { margin: 0; font-size: 20px; font-weight: 800; letter-spacing: -0.5px; }
    .content { padding: 32px 24px; }
    .greeting { font-size: 15px; font-weight: 600; color: #334155; margin-bottom: 12px; }
    .otp-box { background: #f1f5f9; border: 2px dashed #93c5fd; border-radius: 12px; padding: 18px; text-align: center; margin: 24px 0; }
    .otp-code { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 32px; font-weight: 800; letter-spacing: 8px; color: #1d4ed8; }
    .expiry { font-size: 13px; color: #64748b; margin-top: 6px; }
    .notice { font-size: 12px; color: #94a3b8; line-height: 1.5; border-top: 1px solid #f1f5f9; padding-top: 16px; margin-top: 24px; }
    .footer { background: #f8fafc; padding: 16px; text-align: center; font-size: 11px; color: #94a3b8; border-top: 1px solid #f1f5f9; }
  </style>
</head>
<body>
  <div class="card">
    <div class="header">
      <h1>MOLDINS ERP ENTERPRISE</h1>
      <p style="margin: 4px 0 0 0; font-size: 12px; opacity: 0.85;">Authentication & Account Recovery</p>
    </div>
    <div class="content">
      <div class="greeting">Hello ${userName || 'User'},</div>
      <p style="font-size: 14px; color: #475569; line-height: 1.5; margin: 0;">
        We received a request to reset the password for your Moldins ERP account. Use the following One-Time Password (OTP) to complete your verification:
      </p>

      <div class="otp-box">
        <div class="otp-code">${otp}</div>
        <div class="expiry">Valid for 10 minutes only • Single use</div>
      </div>

      <p style="font-size: 13px; color: #64748b; margin: 0 0 16px 0;">
        Enter this 6-digit code on the password reset screen to set your new secret passcode.
      </p>

      <div class="notice">
        <strong>Security Warning:</strong> Never share this OTP with anyone. Moldins administrators will never ask for your OTP. If you did not initiate this request, please notify your business Owner immediately.
      </div>
    </div>
    <div class="footer">
      Moldins ERP • Industrial Operations & Infrastructure OS<br/>
      Secure Automated Notification
    </div>
  </div>
</body>
</html>
  `;
    if (transporter) {
        try {
            await transporter.sendMail({
                from: EMAIL_FROM,
                to: toEmail,
                subject,
                html,
            });
            console.log(`[MAIL] OTP sent successfully via SMTP to ${toEmail}`);
            return { success: true };
        }
        catch (err) {
            console.error('[MAIL] Failed to send email via SMTP:', err.message);
            // Fallback log
            console.log(`[MAIL-FALLBACK-OTP] To: ${toEmail} | Code: ${otp}`);
            return { success: true, preview: `OTP: ${otp} (SMTP offline)` };
        }
    }
    else {
        // Development / Local mode without SMTP configured
        console.log(`====================================================`);
        console.log(`📬 [MOLDINS EMAIL MOCK] Password Reset OTP`);
        console.log(`To:      ${toEmail} (${userName})`);
        console.log(`OTP:     ${otp}`);
        console.log(`Expires: 10 minutes`);
        console.log(`====================================================`);
        return { success: true, preview: `OTP: ${otp}` };
    }
}
/**
 * Send welcome email with login credentials to newly created staff member
 */
async function sendWelcomeStaffCredentialsEmail(toEmail, userName, phone, role, temporaryPass) {
    const subject = `[Moldins ERP] Welcome! Your Staff Workspace Access Credentials`;
    const html = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background-color: #f8fafc; color: #0f172a; margin: 0; padding: 20px; }
    .card { max-width: 520px; margin: 0 auto; background: #ffffff; border-radius: 16px; border: 1px solid #e2e8f0; overflow: hidden; box-shadow: 0 4px 12px rgba(15, 23, 42, 0.05); }
    .header { background: #1e3a8a; color: #ffffff; padding: 24px; text-align: center; }
    .content { padding: 28px 24px; }
    .creds-box { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 18px; margin: 20px 0; font-size: 14px; }
    .creds-row { display: flex; justify-content: space-between; padding: 6px 0; border-bottom: 1px dashed #e2e8f0; }
    .creds-row:last-child { border-bottom: none; }
    .label { color: #64748b; font-weight: 600; }
    .val { color: #0f172a; font-weight: 700; font-family: monospace; }
  </style>
</head>
<body>
  <div class="card">
    <div class="header">
      <h2 style="margin: 0; font-size: 20px;">MOLDINS ERP ENTERPRISE</h2>
      <p style="margin: 4px 0 0 0; font-size: 12px; opacity: 0.85;">Staff Workspace Provisioning</p>
    </div>
    <div class="content">
      <p>Hello <strong>${userName}</strong>,</p>
      <p style="font-size: 14px; color: #475569;">
        An account has been created for you by the business Owner. You have been assigned the role: <strong>${role}</strong>.
      </p>

      <div class="creds-box">
        <div class="creds-row"><span class="label">Phone:</span><span class="val">${phone}</span></div>
        <div class="creds-row"><span class="label">Email:</span><span class="val">${toEmail}</span></div>
        <div class="creds-row"><span class="label">Temporary Password:</span><span class="val">${temporaryPass}</span></div>
      </div>

      <p style="font-size: 13px; color: #64748b;">
        You can log in at any time using either your registered Phone Number or Email Address.
      </p>
    </div>
  </div>
</body>
</html>
  `;
    if (transporter) {
        try {
            await transporter.sendMail({
                from: EMAIL_FROM,
                to: toEmail,
                subject,
                html,
            });
            return { success: true };
        }
        catch (err) {
            console.warn('[MAIL] Could not send welcome email via SMTP:', err.message);
            return { success: false };
        }
    }
    else {
        console.log(`[MOLDINS MOCK] Welcome credentials sent to ${toEmail}: Role=${role}, Pass=${temporaryPass}`);
        return { success: true };
    }
}
