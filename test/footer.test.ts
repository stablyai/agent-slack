import { describe, expect, test } from "bun:test";
import { applyFooter, FOOTER_ENV, resolveFooter } from "../src/slack/footer.ts";

describe("resolveFooter", () => {
  test("returns null when nothing is configured", () => {
    expect(resolveFooter({ enabled: true, env: {} })).toBeNull();
  });

  test("uses the footer from the environment, trimmed", () => {
    expect(resolveFooter({ enabled: true, env: { [FOOTER_ENV]: " Sent by a bot \n" } })).toBe(
      "Sent by a bot",
    );
  });

  test("a blank footer means no footer", () => {
    expect(resolveFooter({ enabled: true, env: { [FOOTER_ENV]: "  \n" } })).toBeNull();
  });

  test("--no-footer skips a configured footer", () => {
    expect(resolveFooter({ enabled: false, env: { [FOOTER_ENV]: "Sent by a bot" } })).toBeNull();
  });

  test("rejects footers longer than Slack's text limit", () => {
    expect(() => resolveFooter({ enabled: true, env: { [FOOTER_ENV]: "x".repeat(3001) } })).toThrow(
      /3000/,
    );
  });
});

describe("applyFooter", () => {
  const footerBlock = { type: "context", elements: [{ type: "mrkdwn", text: "fine print" }] };

  test("leaves the message alone without a footer", () => {
    expect(applyFooter({ text: "hi", blocks: null, footer: null, blocksSupported: true })).toEqual({
      text: "hi",
      blocks: null,
    });
  });

  test("turns plain text into one expanded section plus a context block", () => {
    expect(
      applyFooter({ text: "hi", blocks: null, footer: "fine print", blocksSupported: true }),
    ).toEqual({
      text: "hi\nfine print",
      blocks: [
        { type: "section", text: { type: "mrkdwn", text: "hi" }, expand: true },
        footerBlock,
      ],
    });
  });

  test("appends the context block after existing blocks", () => {
    const blocks = [{ type: "divider" }];
    expect(
      applyFooter({ text: "hi", blocks, footer: "fine print", blocksSupported: true }).blocks,
    ).toEqual([{ type: "divider" }, footerBlock]);
  });

  test("keeps an empty notification text empty when blocks carry the message", () => {
    expect(
      applyFooter({
        text: "",
        blocks: [{ type: "divider" }],
        footer: "fine print",
        blocksSupported: true,
      }).text,
    ).toBe("");
  });

  test("uses a last line of text for messages over one section's limit", () => {
    const text = "a".repeat(3001);
    expect(
      applyFooter({ text, blocks: null, footer: "fine print", blocksSupported: true }),
    ).toEqual({ text: `${text}\nfine print`, blocks: null });
  });

  test("uses a last line of text, or the whole text, when blocks are unsupported", () => {
    expect(
      applyFooter({ text: "hi", blocks: null, footer: "fine print", blocksSupported: false }),
    ).toEqual({ text: "hi\nfine print", blocks: null });
    expect(
      applyFooter({ text: "", blocks: null, footer: "fine print", blocksSupported: false }),
    ).toEqual({ text: "fine print", blocks: null });
  });

  test("leaves an empty edit empty so Slack still rejects it", () => {
    expect(
      applyFooter({ text: "", blocks: null, footer: "fine print", blocksSupported: true }),
    ).toEqual({ text: "", blocks: null });
  });

  test("refuses to exceed Slack's 50-block limit", () => {
    const blocks = Array.from({ length: 50 }, () => ({ type: "divider" }));
    expect(() =>
      applyFooter({ text: "hi", blocks, footer: "fine print", blocksSupported: true }),
    ).toThrow(/50-block limit.*--no-footer/);
  });
});
