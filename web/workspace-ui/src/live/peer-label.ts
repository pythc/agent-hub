// A sender line is metadata only on a server-marked user message. Keep the original text for copy/export.
export function peerMessageLabel(text: string, remotePeer?: boolean): {
  type: 'operator' | 'agent'; name: string; body: string;
} | undefined {
  if (remotePeer !== true) return;
  const prefix = /^\[Remote (operator|Roppo) · ([^\p{Cc}\p{Cf}\u2028\u2029]{1,60})\]\n/u.exec(text);
  if (!prefix || !prefix[2]?.trim()) return;
  return { type: prefix[1] === 'operator' ? 'operator' : 'agent', name: prefix[2], body: text.slice(prefix[0].length) };
}

// Translate only a host-derived role. A person's chosen name is never an i18n key.
export function quoteSpeaker(quote: { origin?: 'self' | 'remote' | 'unavailable'; speaker: string },
  t: (key: string) => string) {
  if (quote.origin === 'unavailable') return t('原消息已不可用');
  if (quote.origin === 'remote') return t('来自远端');
  return quote.origin === 'self' ? t('你') : quote.speaker;
}
