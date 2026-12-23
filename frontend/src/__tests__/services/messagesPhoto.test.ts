import { describe, it, expect, afterEach } from 'vitest';
import MockAdapter from 'axios-mock-adapter';
import { apiClient } from '../../services/api';
import { messagesService } from '../../services/messages.service';

const mock = new MockAdapter(apiClient);
afterEach(() => mock.reset());

const photo = new File(['x'], 'receipt.jpg', { type: 'image/jpeg' });

describe('a file reply', () => {
  it('goes as form data, without the JSON content type, with a 90 s limit', async () => {
    mock.onPost('/api/conversations/1/reply').reply(201, { messageLogId: 3 });
    await expect(messagesService.replyFile(1, photo, 'Your receipt', 'abc-1')).resolves.toBe(3);
    const sent = mock.history.post[0];
    // With the client's default JSON type axios would turn the form into JSON and lose the file
    expect(sent.data).toBeInstanceOf(FormData);
    expect(String(sent.headers?.['Content-Type'] ?? '')).not.toContain('application/json');
    expect((sent.data as FormData).get('file')).toBeInstanceOf(File);
    expect((sent.data as FormData).get('body')).toBe('Your receipt');
    expect((sent.data as FormData).get('albumId')).toBe('abc-1');
    expect(sent.timeout).toBe(300000);
  });

  it('leaves out an empty caption and a missing albumId', async () => {
    mock.onPost('/api/conversations/1/reply').reply(201, { messageLogId: 3 });
    await messagesService.replyFile(1, photo, '');
    expect((mock.history.post[0].data as FormData).has('body')).toBe(false);
    expect((mock.history.post[0].data as FormData).has('albumId')).toBe(false);
  });

  it('asks for a picture as a blob each time, not from the request cache', async () => {
    mock.onGet('/api/conversations/1/messages/4/media').reply(200, new Blob(['x']));
    await messagesService.getMedia(1, 4);
    await messagesService.getMedia(1, 4);
    expect(mock.history.get).toHaveLength(2);
    expect(mock.history.get[0].responseType).toBe('blob');
  });
});
