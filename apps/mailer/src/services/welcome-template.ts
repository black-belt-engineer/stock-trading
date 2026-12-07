// Email clients do not support CSS variables or external stylesheets, so the styles are inline
// and the colors are copied from packages/design-tokens/src/tokens.css (dark theme).
const COLORS = {
  base: "#0c0e12", // --bg-base
  surface: "#13161d", // --bg-surface
  elevated: "#1a1e28", // --bg-elevated
  border: "#232733", // --border-default on --bg-surface
  text: "#e6e8f0", // --text-primary
  secondary: "#7d89a4", // --text-secondary
  brand: "#e2f73f", // --accent-brand
  inverse: "#0c0e12", // --text-inverse
};

const FONT = "'Space Grotesk', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const MONO = "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";

const FEATURES = [
  ["Live quotes", "Prices stream in as they change, with charts and the day's movers."],
  ["Watchlist and alerts", "Star the stocks you follow and get told when they cross your price."],
  ["Paper trading", "Practise with $100,000 of virtual cash. No real money, no risk."],
] as const;

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function renderWelcomeEmail(data: { name: string; appUrl: string }) {
  const name = data.name.trim();
  const greeting = name === "" ? "Welcome to Streamtick" : `Welcome to Streamtick, ${name}`;
  const appUrl = data.appUrl.replace(/\/+$/, "") + "/";
  const subject = "Welcome to Streamtick";

  const featureRows = FEATURES.map(
    ([title, body]) => `
          <tr>
            <td style="padding:0 0 12px 0;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${COLORS.elevated};border-radius:8px;">
                <tr>
                  <td style="padding:14px 16px;font-family:${FONT};">
                    <div style="font-size:14px;font-weight:600;color:${COLORS.text};">${title}</div>
                    <div style="font-size:13px;line-height:20px;color:${COLORS.secondary};padding-top:4px;">${body}</div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>`,
  ).join("");

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="dark">
  <meta name="supported-color-schemes" content="dark">
  <title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;padding:0;background:${COLORS.base};">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;">Your account is ready: live quotes, a watchlist and $100,000 of paper money.</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${COLORS.base};">
    <tr>
      <td align="center" style="padding:32px 16px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:520px;">
          <tr>
            <td style="padding:0 0 20px 4px;font-family:${MONO};font-size:14px;font-weight:700;letter-spacing:0.08em;color:${COLORS.brand};">STREAMTICK</td>
          </tr>
          <tr>
            <td style="background:${COLORS.surface};border:1px solid ${COLORS.border};border-radius:12px;padding:32px 28px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td style="font-family:${FONT};font-size:22px;line-height:30px;font-weight:700;color:${COLORS.text};padding:0 0 12px 0;">${escapeHtml(greeting)}</td>
                </tr>
                <tr>
                  <td style="font-family:${FONT};font-size:15px;line-height:24px;color:${COLORS.secondary};padding:0 0 24px 0;">Your account is ready. Here is what you can do:</td>
                </tr>${featureRows}
                <tr>
                  <td style="padding:12px 0 0 0;">
                    <a href="${escapeHtml(appUrl)}" style="display:inline-block;background:${COLORS.brand};color:${COLORS.inverse};font-family:${FONT};font-size:15px;font-weight:700;text-decoration:none;padding:12px 24px;border-radius:8px;">Open the dashboard</a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:20px 4px 0 4px;font-family:${FONT};font-size:12px;line-height:18px;color:${COLORS.secondary};">You are receiving this email because you created a Streamtick account.</td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const text = [
    `${greeting}!`,
    "",
    "Your account is ready. Here is what you can do:",
    "",
    ...FEATURES.map(([title, body]) => `- ${title}: ${body}`),
    "",
    `Open the dashboard: ${appUrl}`,
    "",
    "You are receiving this email because you created a Streamtick account.",
  ].join("\n");

  return { subject, html, text };
}
