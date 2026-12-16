import { describe, expect, it } from 'vitest';
import { amount, categoryCode, code, digits, lettersOnly, mobile, PERSON_NAME, reference } from './inputs.js';

describe('digits', () => {
  it('drops everything that is not a digit and stops at the limit', () => {
    expect(digits('98abc765 43-21', 10)).toBe('987654321');
    expect(digits('+91 98765 43210 99', 10)).toBe('9198765432');
    expect(digits('abc', 10)).toBe('');
    expect(digits('५६००३८', 6)).toBe(''); // only 0-9 count
  });
});

describe('mobile', () => {
  it('keeps ten digits and drops a pasted country code or leading zero', () => {
    expect(mobile('abc98x76-5 hello')).toBe('98765');
    expect(mobile('+91 98765 43210')).toBe('9876543210');
    expect(mobile('098765 43210')).toBe('9876543210');
    expect(mobile('9198765432')).toBe('9198765432'); // ten digits that happen to start with 91 are left alone
    expect(mobile('987654321012345')).toBe('9876543210');
    expect(mobile('')).toBe('');
  });
});

describe('amount', () => {
  it('keeps one decimal point and two decimals', () => {
    expect(amount('1,299.50')).toBe('1299.50');
    expect(amount('12.3.4')).toBe('12.34');
    expect(amount('₹ 49.999')).toBe('49.99');
    expect(amount('-5')).toBe('5');
    expect(amount('abc')).toBe('');
    expect(amount('123456789')).toBe('1234567');
  });
});

describe('lettersOnly and PERSON_NAME', () => {
  it('removes digits and symbols but keeps real names intact', () => {
    expect(lettersOnly('M33ra N@ir', 80)).toBe('Mra Nir');
    expect(lettersOnly("  Mary-Anne O'Neil Jr.", 80)).toBe("Mary-Anne O'Neil Jr.");
    expect(lettersOnly('मीरा नायर', 80)).toBe('मीरा नायर');
    expect(lettersOnly('<script>', 80)).toBe('script');
    expect(lettersOnly('abcdef', 3)).toBe('abc');
  });
  it('accepts names and refuses anything else', () => {
    for (const ok of ['मीरा नायर', 'Meera Nair', "D'Souza", 'Anne-Marie', 'A. R. Rahman', 'José']) expect(PERSON_NAME.test(ok), ok).toBe(true);
    for (const bad of ['', ' Meera', 'R2D2', '12345', '-Dash', 'a@b']) expect(PERSON_NAME.test(bad), bad).toBe(false);
  });
});

describe('code, categoryCode and reference', () => {
  it('normalise what staff and customers type', () => {
    expect(code(' ord-10002 ', 30)).toBe('ORD-10002');
    expect(code("ORD-1' OR '1'='1", 30)).toBe('ORD-1OR11');
    expect(categoryCode('home decor 2')).toBe('HOMEDECOR');
    expect(reference('UTR 123/456-ab_c', 64)).toBe('UTR123456-ab_c');
  });
});
