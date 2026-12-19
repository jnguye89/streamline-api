import { webReturnUrl } from './web-return-url';

describe('webReturnUrl', () => {
  const origins = ['https://skriin.com', 'http://localhost:4200'];

  it('keeps a page on the website', () => {
    expect(webReturnUrl('https://skriin.com/profile', origins)).toBe(
      'https://skriin.com/profile',
    );
    expect(webReturnUrl('http://localhost:4200/watch?x=1', origins)).toBe(
      'http://localhost:4200/watch?x=1',
    );
  });

  it.each([
    'https://evil.example/profile',
    'https://skriin.com.evil.example/',
    'http://skriin.com/profile',
    'javascript:alert(1)',
    'not a url',
    '',
    42,
    undefined,
  ])('turns down %p', (candidate) => {
    expect(webReturnUrl(candidate, origins)).toBeNull();
  });
});
