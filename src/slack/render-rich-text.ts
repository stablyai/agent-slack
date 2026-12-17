/**
 * Rich-text block rendering helpers extracted from render.ts.
 */

import { isRecord } from "../lib/object-type-guards.ts";

const ENCODED_ID_PATTERN = /^[A-Z0-9]+$/;

function getString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function isSafeEncodedId(value: string): boolean {
  return ENCODED_ID_PATTERN.test(value);
}

export function escapeMrkdwnEntities(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

type ExtractRichTextOptions = {
  escapeEntities?: boolean;
};

export function extractMrkdwnFromRichTextBlock(
  block: unknown,
  options: ExtractRichTextOptions = {},
): string {
  if (!isRecord(block)) {
    return "";
  }
  const elements = Array.isArray(block.elements) ? block.elements : [];
  const out: string[] = [];
  for (const el of elements) {
    const txt = extractMrkdwnFromRichTextElement(el, options);
    if (txt.trim()) {
      out.push(txt);
    }
  }
  return out.join("\n\n");
}

function extractMrkdwnFromRichTextElement(el: unknown, options: ExtractRichTextOptions): string {
  if (!isRecord(el)) {
    return "";
  }
  const t = getString(el.type);

  if (t === "rich_text_section") {
    const parts: string[] = [];
    for (const child of Array.isArray(el.elements) ? el.elements : []) {
      parts.push(extractMrkdwnFromRichTextElement(child, options));
    }
    return parts.join("");
  }

  if (t === "rich_text_preformatted") {
    const parts: string[] = [];
    for (const child of Array.isArray(el.elements) ? el.elements : []) {
      parts.push(extractMrkdwnFromRichTextElement(child, options));
    }
    const text = parts.join("");
    return text ? `\`\`\`${text}\`\`\`` : "";
  }

  if (t === "rich_text_quote") {
    const parts: string[] = [];
    for (const child of Array.isArray(el.elements) ? el.elements : []) {
      parts.push(extractMrkdwnFromRichTextElement(child, options));
    }
    const text = parts.join("").trim();
    if (!text) {
      return "";
    }
    return text
      .split("\n")
      .map((line) => `> ${line}`)
      .join("\n");
  }

  if (t === "rich_text_list") {
    const style = typeof el.style === "string" ? el.style : "bullet";
    const items: string[] = [];
    const itemEls = Array.isArray(el.elements) ? el.elements : [];
    let num = 0;
    for (const item of itemEls) {
      const txt = extractMrkdwnFromRichTextElement(item, options).trim();
      if (!txt) {
        continue;
      }
      num++;
      const prefix = style === "ordered" ? `${num}. ` : "- ";
      items.push(`${prefix}${txt}`);
    }
    return items.join("\n");
  }

  if (t === "text") {
    const raw = getString(el.text);
    const escaped = options.escapeEntities ? escapeMrkdwnEntities(raw) : raw;
    const style = isRecord(el.style) ? el.style : null;
    if (!style) {
      return escaped;
    }
    let text = escaped;
    if (style.code) {
      text = `\`${text}\``;
    }
    if (style.bold) {
      text = `*${text}*`;
    }
    if (style.italic) {
      text = `_${text}_`;
    }
    if (style.strike) {
      text = `~${text}~`;
    }
    return text;
  }

  if (t === "link") {
    const url = getString(el.url);
    const rawText = getString(el.text);
    const text = options.escapeEntities ? escapeMrkdwnEntities(rawText) : rawText;
    if (!url) {
      return text;
    }
    const safeUrl = options.escapeEntities ? url.replace(/&/g, "&amp;") : url;
    return text ? `<${safeUrl}|${text}>` : safeUrl;
  }

  if (t === "emoji") {
    const name = getString(el.name);
    return name ? `:${name}:` : "";
  }

  if (t === "user") {
    const userId = getString(el.user_id);
    return isSafeEncodedId(userId) ? `<@${userId}>` : "";
  }

  if (t === "channel") {
    const channelId = getString(el.channel_id);
    return isSafeEncodedId(channelId) ? `<#${channelId}>` : "";
  }

  if (t === "usergroup") {
    const usergroupId = getString(el.usergroup_id);
    return isSafeEncodedId(usergroupId) ? `<!subteam^${usergroupId}>` : "";
  }

  if (t === "broadcast") {
    const range = getString(el.range);
    return range === "here" || range === "channel" || range === "everyone" ? `<!${range}>` : "";
  }

  return "";
}
