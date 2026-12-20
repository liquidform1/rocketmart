// Usage: npm run make-admin -- you@example.com   (create the account on the site first)
import { run } from '../lib/db.js';

const email = process.argv.slice(2).find(a => !a.startsWith('--'));
if (!email) console.log('Write the email of the account: npm run make-admin -- you@example.com');
else if (run(`UPDATE users SET role='admin' WHERE email=?`, email).changes) console.log(`${email} is an admin now.`);
else { console.log(`There is no account with the email ${email}. Create it on the site first.`); process.exitCode = 1; }
