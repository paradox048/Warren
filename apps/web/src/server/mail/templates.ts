import type { MailMessage } from "./mailer";

const escape = (text: string) =>
  text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

/** A plain page: a greeting, paragraphs, and at most one button. Nothing loaded from elsewhere. */
function html(paragraphs: readonly string[], action?: { label: string; url: string }): string {
  const body = paragraphs.map((p) => `<p style="margin:0 0 16px">${escape(p)}</p>`).join("");
  const button = action
    ? `<p style="margin:24px 0"><a href="${escape(action.url)}" style="display:inline-block;padding:12px 20px;border-radius:10px;background:#5b3fd1;color:#ffffff;font-weight:600;text-decoration:none">${escape(action.label)}</a></p>` +
      `<p style="margin:0 0 16px;color:#565b78;font-size:13px">If the button does not work, copy this address into your browser:<br>${escape(action.url)}</p>`
    : "";
  return (
    `<!doctype html><html><body style="margin:0;padding:24px;background:#eef1f6;font-family:system-ui,sans-serif;font-size:15px;line-height:1.45;color:#1b1d3a">` +
    `<div style="max-width:520px;margin:0 auto;padding:28px;border-radius:14px;background:#ffffff">` +
    `<p style="margin:0 0 20px;font-size:22px;font-weight:700">Warren</p>${body}${button}</div></body></html>`
  );
}

const greeting = (name: string) => (name.trim() ? `Hello ${name.trim()},` : "Hello,");

export function verifyEmailMessage(to: { email: string; name: string }, url: string): MailMessage {
  const lines = [
    greeting(to.name),
    "Confirm this is your email address to finish setting up your Warren account. The link works for one hour.",
    "If you did not sign up for Warren, ignore this email. Nothing happens unless the link is opened.",
  ];
  return {
    to: to.email,
    subject: "Confirm your email address for Warren",
    text: [...lines.slice(0, 2), "", url, "", lines[2]].join("\n"),
    html: html(lines, { label: "Confirm my email address", url }),
  };
}

export function resetPasswordMessage(
  to: { email: string; name: string },
  url: string,
): MailMessage {
  const lines = [
    greeting(to.name),
    "Someone asked to reset the password for your Warren account. Use the link to choose a new one. It works for one hour and only once.",
    "If you did not ask for this, ignore this email. Your password stays as it is.",
  ];
  return {
    to: to.email,
    subject: "Reset your Warren password",
    text: [...lines.slice(0, 2), "", url, "", lines[2]].join("\n"),
    html: html(lines, { label: "Choose a new password", url }),
  };
}

export function passwordChangedMessage(
  to: { email: string; name: string },
  how: "changed" | "reset",
  signInUrl: string,
): MailMessage {
  const lines = [
    greeting(to.name),
    how === "changed"
      ? "The password for your Warren account was just changed. Every other device was signed out."
      : "The password for your Warren account was just reset with a link sent to this address. Every device was signed out.",
    `If this was not you, reset your password now from the sign-in page (${signInUrl}) and check the sessions listed on Settings.`,
  ];
  return {
    to: to.email,
    subject: "Your Warren password was changed",
    text: lines.join("\n\n"),
    html: html(lines),
  };
}
