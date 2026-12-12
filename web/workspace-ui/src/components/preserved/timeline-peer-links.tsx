import { MessageSquare } from 'lucide-react';
import type { PeerLink } from './assistant-lanes';

type Member = { name: string; tone: string };

function description(link: PeerLink, rows: readonly Member[]) {
  const sender =
    (link.sourceIndex !== undefined && rows[link.sourceIndex]?.name) ||
    link.senderName ||
    '同伴';
  const recipient =
    (link.targetIndex !== undefined && rows[link.targetIndex]?.name) ||
    link.recipientName ||
    '同伴';
  const action =
    link.kind === 'question' ? '提问' : link.kind === 'reply' ? '回复' : '通知';
  return sender + ' → ' + recipient + ' · ' + action;
}

function delivery(state: PeerLink['state']) {
  switch (state) {
    case 'queued':
      return '等待投递';
    case 'entering':
      return '正在投递';
    case 'entered':
      return '已送达';
    case 'held':
      return '待核实';
    case 'cancelled':
      return '已取消';
  }
}

type PeerProps = { links: readonly PeerLink[]; rows: readonly Member[] };

export function PeerHistory({
  links,
  rows,
  selected,
  time,
}: PeerProps & { selected: number; time: (at: number) => string }) {
  const related = links.filter(
    (link) => link.sourceIndex === selected || link.targetIndex === selected
  );
  if (!related.length) return null;
  return (
    <ol className="rp-branch__peer-history" aria-label="同级通信">
      {related.map((link) => {
        const at = link.sourceIndex === undefined ? link.deliveredAt : link.sentAt;
        return (
          <li key={link.id}>
            {at !== undefined && <time>{time(at)}</time>}
            {description(link, rows)} · {delivery(link.state)}
          </li>
        );
      })}
    </ol>
  );
}

export function TimelinePeerLinks({
  links,
  rows,
  x,
  y,
  from,
  until,
  time,
}: PeerProps & {
  x: (at: number) => number;
  y: (index: number) => number;
  from: number;
  until: number;
  time: (at: number) => string;
}) {
  const markers = links.flatMap((link) => {
    if (
      link.sentAt === undefined ||
      link.sourceIndex === undefined ||
      link.targetIndex === undefined
    ) {
      return [];
    }
    const endAt = link.deliveredAt ?? link.sentAt;
    if (endAt < from || link.sentAt > until) return [];
    const sign = link.targetIndex > link.sourceIndex ? 1 : -1;
    const left = x(link.sentAt);
    const source = y(link.sourceIndex) + sign * 15;
    const target = y(link.targetIndex) - sign * 15;
    const times =
      link.deliveredAt === undefined
        ? time(link.sentAt)
        : time(link.sentAt) + ' → ' + time(link.deliveredAt);
    const right = x(endAt);
    const mark =
      link.sentAt >= from
        ? { left, top: source + sign * 3 }
        : endAt <= until
          ? { left: right, top: target - sign * 3 }
          : undefined;
    return [
      {
        link,
        left,
        right,
        source,
        target,
        sign,
        mark,
        tone: rows[link.sourceIndex]!.tone,
        title: description(link, rows),
        meta: times + ' · ' + delivery(link.state),
      },
    ];
  });
  if (!markers.length) return null;
  return (
    <>
      <svg
        className="rp-branch__peer-lines"
        width="100%"
        height="100%"
        aria-hidden="true"
      >
        {markers.map(({ link, left, right, source, target, sign, tone }) => (
          <g key={link.id} data-tone={tone} data-state={link.state}>
            <path
              className="rp-branch__peer-route"
              d={`M ${left} ${source} C ${left} ${(source + target) / 2} ${right} ${(source + target) / 2} ${right} ${target}`}
            />
            <path d={`M ${right - 3} ${target - sign * 4} l 3 ${sign * 4} 3 ${-sign * 4}`} />
          </g>
        ))}
      </svg>
      <div className="rp-branch__markers">
        {markers.map(
          ({ link, mark, tone, title, meta }) =>
            mark && (
              <span
                key={link.id}
                className="rp-branch__peer-mark"
                data-tone={tone}
                tabIndex={0}
                role="img"
                aria-label={title + ' · ' + meta}
                data-overview-title={title}
                data-overview-meta={meta}
                style={mark}
              >
                <MessageSquare size={10} aria-hidden="true" />
              </span>
            )
        )}
      </div>
    </>
  );
}
