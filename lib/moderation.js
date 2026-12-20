// The automatic check on listings. What gets through here still waits for staff (see auto_approve_offers).
import { setting } from './db.js';
import { fail } from './util.js';

const CONTACT = [
  /https?:|www\.|\b[a-z0-9-]+\.(com|net|org|gg|io|lol|xyz|shop|store|app|link)\b/i,
  /[^\s@]+@[^\s@]+\.[a-z]{2,}/i,
  /\b(whats\s?app|telegram|snap\s?chat|wechat|text me|dm me|add me on)\b/i,
  /\+\d[\d\s().-]{8,}\d/,
];
const BANNED = /\b(hacked|stolen|carded|carding|phish(ing|ed)?|keylogger|stealer|aim\s?bots?|wall\s?hacks?|cheats?|exploits?|duped|credit cards?|refund method|nsfw|porn|nudes?)\b/i;
// Swear words, also when letters are swapped for numbers or split up with dots. Add your own to this list.
const RUDE = /f+u+c+k|\bs+h+i+t(?!ake)|b+i+t+c+h|\bc+u+n+t|n+i+g+g+(e+r|a+)|\bf+a+g+(g+o+t)?s?\b|\br+e+t+a+r+d|\bn+a+z+i+/i;
const SWAPS = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', '@': 'a', $: 's', '!': 'i' };
const plain = s => s.normalize('NFKD').replace(/[\u0300-\u036f\u200b-\u200f]/g, '').toLowerCase().replace(/[013457@$!]/g, c => SWAPS[c]);

export function checkWords(s, label) {
  const p = plain(s), joined = p.replace(/(?<=\b\w)[\s.*_-]+(?=\w\b)/g, '');
  if (RUDE.test(p) || RUDE.test(joined)) fail(`${label} has a word that isn't allowed here. Please change it.`);
  const own = setting('banned_words').split(',').map(w => plain(w.trim())).find(w => w && p.includes(w));
  if (own) fail(`${label} has a word that isn't allowed here. Please change it.`);
  const b = s.match(BANNED);
  if (b) fail(`${label} can't mention "${b[0]}". The terms say what can be sold.`);
  if (CONTACT.some(r => r.test(s))) fail(`${label} can't have links, emails, phone numbers or other contact details. Buyers can message you on the site.`);
  return s;
}
export function checkName(s) {
  checkWords(s, 'The product name');
  const letters = s.replace(/[^\p{L}]/gu, '');
  if (letters.length < 3) fail('The product name needs some real words.');
  if (letters.length > 12 && letters === letters.toUpperCase()) fail('Please don\'t write the whole product name in capitals.');
  return s;
}
