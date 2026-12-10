import { describe, expect, it } from 'vitest';
import { imageReplyGroups } from '../web/workspace-ui/src/live/image-replies.ts';

const turn = { role: 'assistant', runId: 'turn', speaker: { id: 'direct', kind: 'router' } };
const image = { ...turn, id: 'chat-images:first', imageShare: 'first' };
const reply = { ...turn, id: 'reply:direct:turn' };

describe('workspace Chat image replies', () => {
  it('renders the photo before the answer and keeps the same group when the answer arrives', () => {
    expect(imageReplyGroups([image])).toEqual([{ key: image.id, message: image, shares: [image] }]);
    expect(imageReplyGroups([image, reply])).toEqual([{ key: image.id, message: reply, shares: [image] }]);
  });

  it('keeps multiple image shares with an answer that started streaming first', () => {
    const second = { ...image, id: 'chat-images:second', imageShare: 'second' };
    const laterReply = { ...reply, id: 'reply:resume:turn' };
    expect(imageReplyGroups([reply, image, second, laterReply])).toEqual([
      { key: reply.id, message: reply, shares: [image, second] },
      { key: laterReply.id, message: laterReply },
    ]);
  });

  it.each([
    { ...reply, runId: 'other-turn' },
    { ...reply, speaker: { id: 'worker', kind: 'worker' } },
    { ...reply, ticketId: 'other-task' },
    { ...reply, recipient: { id: 'worker' } },
    { ...reply, id: 'decision:turn' },
  ])('keeps separate records when a reply belongs to another scope or is a card', (other) => {
    expect(imageReplyGroups([image, other])).toEqual([
      { key: image.id, message: image, shares: [image] },
      { key: other.id, message: other },
    ]);
  });

  it('preserves the order when a new request arrived between the image and the answer', () => {
    const user = { ...turn, id: 'user:follow-up', role: 'user', runId: 'follow-up' };
    expect(imageReplyGroups([image, user, reply])).toEqual([
      { key: image.id, message: image, shares: [image] },
      { key: user.id, message: user },
      { key: reply.id, message: reply },
    ]);
  });
});
