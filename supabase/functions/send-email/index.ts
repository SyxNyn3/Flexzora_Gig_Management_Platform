// Supabase "Send Email" auth hook — replaces gotrue's built-in SMTP mailer.
// Every auth email (signup confirm, password reset, magic link, email
// change, invite, reauth code) is delivered through our shared provider
// chain (Resend primary on the verified flexzora.pro domain, AgentMail
// fallback) instead of Supabase SMTP, which was failing with
// "Error sending confirmation email".
//
// Security: Supabase signs every hook call with the Standard Webhooks
// spec (webhook-id / webhook-timestamp / webhook-signature headers).
// We verify the HMAC against SEND_EMAIL_HOOK_SECRET before trusting the
// payload — the function itself is deployed with verify_jwt=false because
// Supabase Auth is the caller, not a user JWT.

import { serve } from "https://deno.land/std@0.192.0/http/server.ts";
import { Webhook } from "https://esm.sh/standardwebhooks@1.0.0";
import { sendMail } from "../_shared/mail.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const HOOK_SECRET = (Deno.env.get("SEND_EMAIL_HOOK_SECRET") || "").replace("v1,whsec_", "");

// Per-action copy. `code` actions (reauthentication) show the 6-8 digit
// token inline instead of a link; everything else gets a verify link.
const ACTIONS: Record<string, { subject: string; heading: string; body: string; cta: string }> = {
  signup: {
    subject: "Confirm your Flexzora account",
    heading: "Confirm your email address",
    body: "Follow the link below to confirm this email address and finish creating your Flexzora account.",
    cta: "Confirm email address",
  },
  recovery: {
    subject: "Reset your Flexzora password",
    heading: "Reset your password",
    body: "We received a request to reset your Flexzora password. Follow the link below to choose a new one. If you didn't request this, you can safely ignore this email.",
    cta: "Reset password",
  },
  magiclink: {
    subject: "Your Flexzora sign-in link",
    heading: "Your sign-in link",
    body: "Follow the link below to sign in to Flexzora. This link expires shortly and can only be used once.",
    cta: "Sign in",
  },
  email_change: {
    subject: "Confirm your new Flexzora email",
    heading: "Confirm your new email address",
    body: "Follow the link below to confirm this as your new Flexzora email address. If you didn't request this change, you can safely ignore this email.",
    cta: "Confirm new email",
  },
  invite: {
    subject: "You've been invited to Flexzora",
    heading: "You've been invited",
    body: "You've been invited to create a Flexzora account. Follow the link below to accept.",
    cta: "Accept invitation",
  },
  reauthentication: {
    subject: "Your Flexzora verification code",
    heading: "Your verification code",
    body: "Use the code below to verify your identity. It expires shortly.",
    cta: "",
  },
  email: {
    subject: "Your Flexzora account",
    heading: "Flexzora account notification",
    body: "Follow the link below to continue.",
    cta: "Continue",
  },
};

// Account-event notifications carry no action link — they just inform.
const NOTICE_ACTIONS = new Set([
  "password_changed_notification",
  "email_changed_notification",
  "phone_changed_notification",
  "identity_linked_notification",
  "identity_unlinked_notification",
  "mfa_factor_enrolled_notification",
  "mfa_factor_unenrolled_notification",
]);

function page(inner: string): string {
  return `<!doctype html><html><body style="margin:0;padding:0;background:#0A0A0B;font-family:Arial,sans-serif">
  <div style="max-width:520px;margin:0 auto;padding:40px 20px">
    <div style="background:#141416;border:1px solid #27272a;border-radius:12px;padding:32px">
      <div style="font-size:22px;font-weight:800;color:#ffffff;letter-spacing:-0.5px;margin-bottom:4px">Flex<span style="color:#fbbf24">zora</span></div>
      <div style="font-size:11px;letter-spacing:3px;text-transform:uppercase;color:#71717a;margin-bottom:24px">Crew Marketplace</div>
      ${inner}
    </div>
    <p style="font-size:11px;color:#52525b;text-align:center;margin-top:16px">Flexzora · flexzora.pro</p>
  </div></body></html>`;
}

serve(async (req) => {
  if (req.method !== "POST") {
    return new Response("method not allowed", { status: 405 });
  }
  if (!HOOK_SECRET) {
    return new Response(JSON.stringify({ error: "hook secret not configured" }), { status: 500 });
  }

  const payload = await req.text();
  const headers = Object.fromEntries(req.headers);

  let data: { user: { email?: string }; email_data: Record<string, string> };
  try {
    const wh = new Webhook(HOOK_SECRET);
    data = wh.verify(payload, headers) as typeof data;
  } catch {
    return new Response(JSON.stringify({ error: { message: "invalid signature" } }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    });
  }

  const to = data.user?.email;
  const ed = data.email_data || {};
  const action = ed.email_action_type || "email";

  if (!to) {
    return new Response(JSON.stringify({ error: { message: "no recipient" } }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  // Notification-only actions: acknowledge with a minimal email so the
  // user still gets the security notice, but skip link construction.
  if (NOTICE_ACTIONS.has(action)) {
    const friendly = action.replace(/_notification$/, "").replace(/_/g, " ");
    const inner = `<h2 style="color:#fff;font-size:18px;margin:0 0 12px">Account update</h2>
      <p style="color:#a1a1aa;font-size:14px;line-height:1.6;margin:0">Your Flexzora account had a change: <strong style="color:#fff">${friendly}</strong>. If this wasn't you, reset your password and contact support immediately.</p>`;
    const { sent } = await sendMail(
      { to: [to], subject: "Your Flexzora account was updated", html: page(inner), text: `Your Flexzora account was updated: ${friendly}.` },
      Deno.env.toObject(),
    );
    return new Response(JSON.stringify({}), {
      status: sent ? 200 : 502,
      headers: { "Content-Type": "application/json" },
    });
  }

  const tpl = ACTIONS[action] || ACTIONS.email;
  let inner: string;

  if (action === "reauthentication" && ed.token) {
    // OTP-style code — no link, the digits are the payload.
    inner = `<h2 style="color:#fff;font-size:18px;margin:0 0 12px">${tpl.heading}</h2>
      <p style="color:#a1a1aa;font-size:14px;line-height:1.6;margin:0 0 20px">${tpl.body}</p>
      <div style="background:#0A0A0B;border:1px solid #fbbf24;border-radius:8px;padding:16px;text-align:center;font-size:32px;font-weight:800;letter-spacing:8px;color:#fbbf24">${ed.token}</div>`;
  } else {
    // Standard verify link: gotrue's /verify endpoint consumes token_hash
    // and type, then forwards to the caller's redirect_to.
    const verifyUrl = `${SUPABASE_URL}/auth/v1/verify?token=${encodeURIComponent(ed.token_hash)}&type=${encodeURIComponent(action)}&redirect_to=${encodeURIComponent(ed.redirect_to || "")}`;
    inner = `<h2 style="color:#fff;font-size:18px;margin:0 0 12px">${tpl.heading}</h2>
      <p style="color:#a1a1aa;font-size:14px;line-height:1.6;margin:0 0 24px">${tpl.body}</p>
      <a href="${verifyUrl}" style="display:inline-block;background:#fbbf24;color:#09090b;font-weight:700;font-size:14px;text-decoration:none;padding:12px 28px;border-radius:8px">${tpl.cta}</a>
      <p style="color:#52525b;font-size:11px;line-height:1.5;margin:24px 0 0">Button not working? Paste this link into your browser:<br><span style="color:#71717a;word-break:break-all">${verifyUrl}</span></p>`;
  }

  const { sent } = await sendMail(
    {
      to: [to],
      subject: tpl.subject,
      html: page(inner),
      text: `${tpl.heading}\n\n${action === "reauthentication" ? `Code: ${ed.token}` : `Link: ${SUPABASE_URL}/auth/v1/verify?token=${ed.token_hash}&type=${action}`}`,
    },
    Deno.env.toObject(),
  );

  // 502 on provider failure lets Supabase surface the error instead of
  // silently dropping the email — matches the old 500 behavior users saw.
  return new Response(JSON.stringify({}), {
    status: sent ? 200 : 502,
    headers: { "Content-Type": "application/json" },
  });
});
