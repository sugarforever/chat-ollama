const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const TITLE_LIMIT = 60;
const greeting = /^(?:hi(?: there)?|hello|hey|你好|您好|早上好)[\s,.!?，。！？]*$/iu;

export function conversationTitle(content: string): string {
  const opening = content.slice(0, 4096);
  const lines = opening
    .replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)/g, "")
    .split(/\r?\n/)
    .map((line) => line
      .trim()
      .replace(/^(?:#{1,6}|>|[-*+])\s+/, "")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/^\*\*(.+)\*\*$/, "$1")
      .replace(/\s+/gu, " ")
      .trim())
    .filter((line) => /[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(line));
  const first = lines.find((line) => !greeting.test(line)) ?? lines[0];
  if (!first) return /```|~~~/.test(opening) ? "Code discussion" : "Conversation";

  const task = first
    .replace(/^(?:(?:please|(?:could|can|would) you(?: please)?|help me)\s+)+/iu, "")
    .replace(/^(?:请(?:你|帮我)|能(?:不能|否)帮我|帮我)[，,\s]*/u, "");
  const summary = task.replace(/[.!?。！？]+$/u, "").trim() || first;
  const title = task === first ? summary : summary.replace(/^[a-z]/u, (letter) => letter.toUpperCase());
  const segments = [...graphemes.segment(title)];
  if (segments.length <= TITLE_LIMIT) return title;
  const prefix = title.slice(0, segments[TITLE_LIMIT - 1].index);
  const boundary = prefix.lastIndexOf(" ");
  const end = boundary > prefix.length / 2 ? prefix.slice(0, boundary) : prefix;
  return `${end.trimEnd()}…`;
}
