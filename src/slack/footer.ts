export const FOOTER_ENV = "AGENT_SLACK_FOOTER";

const SECTION_TEXT_LIMIT = 3000;
const MAX_BLOCKS = 50;

/**
 * Resolve the footer for `message send` / `message edit`: nothing with
 * `--no-footer`, else AGENT_SLACK_FOOTER. Blank means no footer.
 */
export function resolveFooter(input: {
  enabled: boolean;
  env?: Record<string, string | undefined>;
}): string | null {
  if (!input.enabled) {
    return null;
  }
  const env = input.env ?? process.env;
  const trimmed = env[FOOTER_ENV]?.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.length > SECTION_TEXT_LIMIT) {
    throw new Error(`Footer is ${trimmed.length} characters; Slack allows ${SECTION_TEXT_LIMIT}.`);
  }
  return trimmed;
}

/**
 * Append the footer as a small-print context block. Plain text becomes one
 * expanded mrkdwn section first. Where blocks can't carry it (file uploads, or
 * text over one section's limit), the footer becomes the last line of the
 * text. An empty edit is left alone so Slack still rejects it.
 */
export function applyFooter(input: {
  text: string;
  blocks: unknown[] | null;
  footer: string | null;
  blocksSupported: boolean;
}): { text: string; blocks: unknown[] | null } {
  const { text, blocks, footer } = input;
  if (!footer) {
    return { text, blocks };
  }
  if (!input.blocksSupported) {
    return { text: text ? `${text}\n${footer}` : footer, blocks };
  }
  if (!text && !blocks) {
    return { text, blocks };
  }
  if (!blocks && text.length > SECTION_TEXT_LIMIT) {
    return { text: `${text}\n${footer}`, blocks };
  }
  const body = blocks ?? [{ type: "section", text: { type: "mrkdwn", text }, expand: true }];
  if (body.length + 1 > MAX_BLOCKS) {
    throw new Error(
      `Message has ${body.length} blocks; adding the footer would exceed Slack's ${MAX_BLOCKS}-block limit. Pass --no-footer or shorten the message.`,
    );
  }
  return {
    // With blocks, `text` is only the notification; leave it empty when the caller did.
    text: text ? `${text}\n${footer}` : text,
    blocks: [...body, { type: "context", elements: [{ type: "mrkdwn", text: footer }] }],
  };
}
