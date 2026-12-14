import {
  checkContent,
  MAX_CONTENT_LENGTH,
  PostContentError,
  withRootContent,
} from './post.content.update';

const value = () => [
  { id: 'root', content: '<p>old</p>', delay: 0, image: [{ id: 'm1', path: 'a.png' }] },
  { id: 'c1', content: '<p>comment</p>', delay: 5, image: [] },
];

describe('withRootContent', () => {
  it('replaces only the main post content', () => {
    const out = withRootContent(value(), 'root', '<p>new</p>');
    expect(out[0]).toEqual({ id: 'root', content: '<p>new</p>', delay: 0, image: [{ id: 'm1', path: 'a.png' }] });
    expect(out[1]).toEqual(value()[1]);
  });

  it('leaves everything as it is without new content', () => {
    expect(withRootContent(value(), 'root', undefined)).toEqual(value());
  });

  it('does not mutate the input', () => {
    const v = value();
    withRootContent(v, 'root', '<p>new</p>');
    expect(v).toEqual(value());
  });

  it('changes nothing when the root id is not in the list', () => {
    expect(withRootContent(value(), 'other', '<p>new</p>')).toEqual(value());
  });
});

describe('checkContent', () => {
  it('accepts non-empty html', () => {
    expect(checkContent('<p>hi</p>')).toBe('<p>hi</p>');
  });

  it.each([undefined, null, 3, {}])('refuses %p', (c) => {
    expect(() => checkContent(c)).toThrow(PostContentError);
  });

  it('refuses blank content', () => {
    expect(() => checkContent('   ')).toThrow(PostContentError);
  });

  it('refuses content over the limit', () => {
    expect(() => checkContent('a'.repeat(MAX_CONTENT_LENGTH + 1))).toThrow(PostContentError);
  });
});
