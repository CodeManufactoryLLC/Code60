// Scan keys independently. Consuming an entire assignment here would skip
// subsequent credentials in compact objects or on the same line.
const field =
  /(?:^|(?<=[\s{,;.]))["']?(?:password|api[_-]?key|access[_-]?token)["']?\s*([:=])(?!=|>)[ \t]*/gim;
const initializer = /^[a-zA-Z_$][\w$.[\]<>|?]*[ \t]*=(?!=|>)[ \t]*(?=\S)/;
const identifier = /^[a-zA-Z_$][\w$]*(?:\??\.[a-zA-Z_$][\w$]*)*$/;

/** Names of types, which follow a field in schemas, interfaces and table definitions. */
const typeName =
  /^(?:string|str|text|varchar|nvarchar|char|citext|bytes|blob|int|integer|number|bool|boolean|uuid|any|unknown|secretstr)$/i;
/** Words that say a field is unset or how a form treats it, never its value. */
const keyword = /^(?:required|optional|true|false|null|none|nil|undefined)$/i;

/**
 * Text that stands where a value will go: a mask, a `<placeholder>`, "your-key", or a reference
 * the shell or a template fills in (`$NAME`, `${NAME}`, `$(command)`, `%NAME%`, `{{name}}`).
 */
function standIn(value: string) {
  return (
    /^([*x\u2022.\u00b7_-])\1+$/i.test(value) ||
    /^<[^<>]*>/.test(value) ||
    /^your[-_ a-z]/i.test(value) ||
    /^(?:\$\{[^}]*\}|\$\([^)]*\)|\$[A-Z_][A-Z0-9_]*\b|%[A-Z_][A-Z0-9_]*%|\{\{[^}]*\}\})/.test(value)
  );
}

// A field name alone is no evidence: it also introduces types, labels, prose and code. Look for
// evidence of a secret in the value itself rather than trying to enumerate safe documents.
function credentialValue(rest: string, equals: boolean, prefix: string) {
  // A type annotation or destructuring alias may precede a default value.
  const typed = !equals && initializer.exec(rest);
  const value = (typed ? rest.slice(typed[0].length) : rest).trimStart();
  const quote = value[0];
  if (quote === '"' || quote === "'" || quote === "`") {
    // A quoted literal is a value unless it is empty, a type name or a stand-in for one.
    const line = value.slice(1, /[\r\n]/.exec(value)?.index ?? value.length);
    const end = line.indexOf(quote);
    const inner = end < 0 ? line : line.slice(0, end);
    return !(inner === "" || typeName.test(inner) || keyword.test(inner) || standIn(inner));
  }
  const token = /^[^\s,;}\]]+/.exec(value)?.[0];
  if (!token || token.startsWith("{") || token.startsWith("[")) return false;
  if (keyword.test(token) || standIn(value)) return false;

  // In code, bare names, member references and calls are expressions. Don't
  // interpret opaque dotted tokens in configuration as source references.
  const declaration = /\b(?:const|let|var|val|final|return)[ \t]+$/.test(prefix);
  const property = /\{(?:[^{}]*,)?\s*$/.test(prefix);
  const member = /[\w$]\.[ \t]*$/.test(prefix);
  const source = declaration || (property && /^\s*[,;}]/.test(value.slice(token.length)));
  if (
    identifier.test(token) &&
    (source ||
      token.startsWith("process.env.") ||
      ((property || member) && token.includes(".")) ||
      (member && /^[a-zA-Z]+$/.test(token) && value[token.length] === ";"))
  )
    return false;
  // A lookup such as request.form["password"] or os.environ["API_KEY"] reads the value elsewhere.
  if (/^[a-zA-Z_$][\w$]*(?:\.[a-zA-Z_$][\w$]*)*\[/.test(token)) return false;
  const call = token.indexOf("(");
  if (call > 0 && identifier.test(token.slice(0, call))) {
    const name = token.slice(0, call);
    const close = value.indexOf(")", call);
    const args = value.slice(call + 1, close < 0 ? value.length : close);
    // A call with no argument, or with names or text as arguments, is code. One with only
    // digits, such as MyPass(2026), may be a value, unless it is a sized type like varchar(255).
    if (
      args.trim() === "" ||
      /[a-zA-Z"'`]/.test(args) ||
      typeName.test(name) ||
      property ||
      declaration ||
      name.includes(".")
    )
      return false;
  }

  // As in the original settings-file policy, an unquoted '=' assignment
  // supplies a value even when it contains only letters.
  if (equals || typed) return true;
  if (/^\d+(?:[-–]\d+)?[ \t]+\p{L}/u.test(value)) return false;
  // After a colon, plain words are a label, a type or prose ("password: bcrypt", "Password:
  // minimum twelve characters"). Only a token shaped like a secret counts.
  return /\d|[@#$%^&*+=/\\|~]|\w[_.-]\w|\w![\w!]|^[a-zA-Z]{20,}$/.test(token);
}

/** Refuses text that holds a credential, so a workspace file never keeps or shares one. */
export function readable(text: string) {
  const message = "Remove credentials before sharing this file.";
  if (/-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/i.test(text)) throw new Error(message);
  for (const match of text.matchAll(field)) {
    const prefix = text.slice(Math.max(0, match.index - 80), match.index);
    const rest = text.slice(match.index + match[0].length);
    if (credentialValue(rest, match[1] === "=", prefix)) throw new Error(message);
  }
}
