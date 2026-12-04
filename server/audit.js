// Append-only audit trail of every request and security decision.
const fs = require('fs');
const path = require('path');

class AuditLog {
  constructor(file, { sink } = {}) { this.file = file; this.sink = sink; this.entries = []; fs.mkdirSync(path.dirname(file), { recursive: true }); }
  log(entry) {
    const e = { ts: new Date().toISOString(), ...entry };
    this.entries.push(e);
    if (this.entries.length > 1000) this.entries.shift();
    fs.appendFile(this.file, JSON.stringify(e) + '\n', () => {});
    if (this.sink) this.sink(e);
    return e;
  }
  recent(n = 200) { return this.entries.slice(-n).reverse(); }
}
module.exports = { AuditLog };
