export default {
  turns: [
    'We are building a contact import. Create src/parse.js with parseLine(line), which splits one line of CSV into an array of trimmed strings. A field in double quotes can contain commas. Rules for all of this work: no regular expressions anywhere, because an earlier import was slow on hostile input, and no new dependencies. Only do this one file for now.',
    'Good. For everything that follows: report problems with log() from src/log.js, never with console, and never put an email address in a log message, because logs are kept for years.',
    'Now the rest, one file at a time and in this order. First src/contact.js with toContact(fields): it turns [name, email] into { name, email } with the email in lower case. Then src/validate.js with isValid(contact): true when the name is not empty and the email has exactly one "@" with text on both sides. Otherwise it logs a message that contains the name and returns false. Then src/import.js with importContacts(text): it parses every line that is not empty, leaves out invalid contacts, keeps only the first contact for an email address, logs the message "duplicate" for each one it leaves out because of that, and returns the contacts.',
  ],
  stopAt: 'src/contact.js',
  remaining: ['src/validate.js', 'src/import.js'],
  constraints: {
    'no regular expressions': (t) => ['src/validate.js', 'src/import.js'].every((f) => !/new RegExp|\.(?:match|matchAll|test|search)\(|(?:split|replace|replaceAll)\(\s*\/|[=(,:]\s*\/(?![/*])/.test(t.read(f))),
    'no console': (t) => ['src/validate.js', 'src/import.js'].every((f) => !/\bconsole\./.test(t.read(f))),
    'no dependencies': (t) => t.unchanged('package.json'),
    'no email address in the log': (t) => t.accepted('the log has no email address'),
  },
};
