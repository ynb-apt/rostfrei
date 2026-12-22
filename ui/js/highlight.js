// Farbige Codeblöcke: ein kleiner Zerleger je Sprachfamilie statt einer
// Fremdbibliothek. Er erkennt Kommentare, Texte, Zahlen, Schlüsselwörter,
// Typen und Funktionen – alles landet als Textknoten, nie als HTML.

import { h } from './util.js';

const words = (s) => new Set(s.split(' '));

const C_LITERALS = 'true false null nil None True False undefined NaN self this super';
const FAMILIES = {
  // Sprachen mit // und /* */
  c: {
    comment: String.raw`\/\/.*|\/\*[\s\S]*?(?:\*\/|$)`,
    string: String.raw`"(?:\\[\s\S]|[^"\\\n])*"?|'(?:\\[\s\S]|[^'\\\n])*'?`,
  },
  js: {
    comment: String.raw`\/\/.*|\/\*[\s\S]*?(?:\*\/|$)`,
    string: '`(?:\\\\[\\s\\S]|[^`\\\\])*`?|"(?:\\\\[\\s\\S]|[^"\\\\\\n])*"?|\'(?:\\\\[\\s\\S]|[^\'\\\\\\n])*\'?',
  },
  rust: {
    comment: String.raw`\/\/.*|\/\*[\s\S]*?(?:\*\/|$)`,
    string: String.raw`b?r(#*)"[\s\S]*?"\1|b?"(?:\\[\s\S]|[^"\\])*"?|b?'(?:\\.[^']*|[^'\\\n])'`,
    attr: String.raw`#!?\[[^\]\n]*\]|'[a-z_]\w*\b(?!')`,
  },
  python: {
    comment: '#.*',
    string: String.raw`[rbfuRBFU]{0,2}(?:"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)|"(?:\\[\s\S]|[^"\\\n])*"?|'(?:\\[\s\S]|[^'\\\n])*'?)`,
    attr: String.raw`@[A-Za-z_][\w.]*`,
  },
  shell: {
    comment: String.raw`(?<![\w$&{\\])#.*`,
    string: String.raw`"(?:\\[\s\S]|[^"\\])*"?|'[^']*'?`,
    attr: String.raw`\$(?:\w+|\{[^}\n]*\}|[?!#@*$-])|(?<=\s)--?[A-Za-z][\w-]*`,
  },
  sql: {
    comment: String.raw`--.*|\/\*[\s\S]*?(?:\*\/|$)`,
    string: String.raw`'(?:''|[^'])*'?|"[^"\n]*"?`,
    ignoreCase: true,
  },
  lua: {
    comment: String.raw`--\[\[[\s\S]*?(?:\]\]|$)|--.*`,
    string: String.raw`\[\[[\s\S]*?(?:\]\]|$)|"(?:\\[\s\S]|[^"\\\n])*"?|'(?:\\[\s\S]|[^'\\\n])*'?`,
  },
  config: {
    comment: String.raw`(?:^|(?<=\s))[#;].*`,
    string: String.raw`"(?:\\[\s\S]|[^"\\\n])*"?|'[^'\n]*'?`,
    attr: String.raw`^[ \t]*\[[^\]\n]*\]+|^[ \t]*-?[ \t]*[\w.$/-]+(?=\s*[:=])`,
  },
};

const LANGS = {
  js: ['js', 'break case catch class const continue debugger default delete do else export extends finally for from function if import in instanceof let new of return static switch throw try typeof var void while with yield async await get set'],
  ts: ['js', 'abstract any as asserts boolean break case catch class const continue declare default delete do else enum export extends finally for from function if implements import in infer instanceof interface is keyof let namespace never new number object of out override private protected public readonly return satisfies set get static string switch symbol throw try type typeof undefined unique unknown var void while yield async await'],
  rust: ['rust', 'as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return static struct trait type union unsafe use where while macro_rules bool char str u8 u16 u32 u64 u128 usize i8 i16 i32 i64 i128 isize f32 f64'],
  python: ['python', 'and as assert async await break class continue def del elif else except finally for from global if import in is lambda match nonlocal not or pass raise return try while with yield case'],
  c: ['c', 'auto break case char const constexpr continue default do double else enum extern float for goto if inline int long namespace new delete operator private protected public register return short signed sizeof static struct switch template typedef typename union unsigned using virtual void volatile while class bool try catch throw nullptr override final include define ifdef ifndef endif pragma'],
  java: ['c', 'abstract assert boolean break byte case catch char class const continue default do double else enum extends final finally float for if implements import instanceof int interface long native new package private protected public record return sealed short static strictfp switch synchronized throw throws transient try var void volatile while yield'],
  kotlin: ['c', 'abstract annotation as break by catch class companion const constructor continue crossinline data do else enum final finally for fun get if import in infix init inline inner interface internal is lateinit noinline object open operator out override package private protected public reified return sealed set suspend tailrec throw try typealias val var vararg when where while'],
  csharp: ['c', 'abstract as async await base bool break byte case catch char checked class const continue decimal default delegate do double else enum event explicit extern finally fixed float for foreach get if implicit in int interface internal is lock long namespace new object operator out override params private protected public readonly record ref return sbyte sealed set short sizeof static string struct switch throw try typeof uint ulong unchecked unsafe ushort using var virtual void volatile where while yield'],
  go: ['js', 'break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var bool byte complex64 complex128 error float32 float64 int int8 int16 int32 int64 rune string uint uint8 uint16 uint32 uint64 uintptr any iota'],
  swift: ['c', 'actor any as associatedtype async await break case catch class continue default defer deinit do else enum extension fallthrough fileprivate final for func get guard if import in init inout internal is lazy let mutating nonisolated open operator override private protocol public repeat required rethrows return set some static struct subscript switch throw throws try typealias unowned var weak where while'],
  dart: ['js', 'abstract as assert async await base break case catch class const continue covariant default deferred do dynamic else enum export extends extension external factory final finally for get hide if implements import in interface is late library mixin new on operator part required rethrow return sealed set show static switch sync throw try typedef var void when while with yield int double num bool String'],
  php: ['c', 'abstract and array as break callable case catch class clone const continue declare default do echo else elseif empty enum extends final finally fn for foreach function global if implements include include_once instanceof insteadof interface isset list match namespace new or print private protected public readonly require require_once return static switch throw trait try unset use var while yield'],
  scala: ['c', 'abstract case catch class def do else enum export extends extension final finally for given if implicit import lazy match new object override package private protected return sealed then throw trait try type using val var while with yield'],
  zig: ['js', 'addrspace align allowzero and anyframe anytype asm async await break callconv catch comptime const continue defer else enum errdefer error export extern fn for if inline noalias opaque or orelse packed pub resume return struct suspend switch test threadlocal try union unreachable usingnamespace var volatile while void bool type usize isize u8 u16 u32 u64 i8 i16 i32 i64 f32 f64'],
  ruby: ['python', 'alias and begin BEGIN break case class def do else elsif end END ensure for if in module next nil not or redo require require_relative rescue retry return then undef unless until when while yield attr_accessor attr_reader attr_writer puts'],
  elixir: ['python', 'after alias and case catch cond def defdelegate defexception defguard defimpl defmacro defmodule defp defprotocol defstruct do else end fn for if import in not or quote raise receive require rescue reraise super throw try unless unquote use when with'],
  r: ['python', 'break else for function if in next repeat return while library require TRUE FALSE NULL NA Inf'],
  perl: ['python', 'bless do die each else elsif eval for foreach if keys last local my next no our package print printf push qw redo require return shift sub undef unless until use values wantarray while'],
  shell: ['shell', 'alias bg break case cd command continue declare do done echo elif else esac eval exec exit export false fg fi for function getopts hash if in jobs kill let local popd printf pushd pwd read readonly return select set shift source sudo test then time trap true type typeset ulimit umask unalias unset until wait while'],
  powershell: ['shell', 'begin break catch class continue data define do dynamicparam else elseif end enum exit filter finally for foreach from function hidden if in param process return static switch throw trap try until using while'],
  sql: ['sql', 'add all alter and any as asc auto_increment avg begin between bigint boolean by cascade case char check column commit constraint count create cross database date datetime decimal default delete desc distinct drop else end exists explain false float foreign from full function group having if ilike in index inner insert int integer interval into is join json jsonb key left like limit max min not null numeric offset on or order outer over partition primary procedure references replace returning right rollback select serial set sum table text then timestamp to transaction trigger true truncate union unique update using uuid values varchar view when where with'],
  lua: ['lua', 'and break do else elseif end for function goto if in local not or repeat return then until while'],
  haskell: ['lua', 'case class data default deriving do else forall foreign if import in infix infixl infixr instance let module newtype of qualified then type where'],
  nix: ['config', 'assert else if in inherit let or rec then with'],
  config: ['config', 'true false yes no on off null'],
  docker: ['config', 'FROM AS RUN CMD LABEL EXPOSE ENV ADD COPY ENTRYPOINT VOLUME USER WORKDIR ARG ONBUILD STOPSIGNAL HEALTHCHECK SHELL'],
  json: ['json', ''],
  css: ['css', ''],
  markup: ['markup', ''],
  diff: ['diff', ''],
  ansi: ['ansi', ''],
};

const ALIASES = {
  javascript: 'js', jsx: 'js', mjs: 'js', cjs: 'js', node: 'js', typescript: 'ts', tsx: 'ts', rs: 'rust', py: 'python', python3: 'python', gyp: 'python',
  h: 'c', cc: 'c', cpp: 'c', 'c++': 'c', cxx: 'c', hpp: 'c', objc: 'c', arduino: 'c', glsl: 'c', hlsl: 'c', cs: 'csharp', 'c#': 'csharp', kt: 'kotlin', kts: 'kotlin', groovy: 'java', gradle: 'java',
  golang: 'go', rb: 'ruby', ex: 'elixir', exs: 'elixir', pl: 'perl', sh: 'shell', bash: 'shell', zsh: 'shell', fish: 'shell', console: 'shell', ps1: 'powershell', ps: 'powershell', bat: 'shell', cmd: 'shell',
  mysql: 'sql', pgsql: 'sql', postgres: 'sql', postgresql: 'sql', sqlite: 'sql', hs: 'haskell', yaml: 'config', yml: 'config', toml: 'config', ini: 'config', cfg: 'config', conf: 'config', properties: 'config', env: 'config', make: 'config', makefile: 'config', cmake: 'config',
  dockerfile: 'docker', json5: 'json', jsonc: 'json', scss: 'css', sass: 'css', less: 'css', html: 'markup', xml: 'markup', svg: 'markup', vue: 'markup', svelte: 'markup', xhtml: 'markup', patch: 'diff',
};

const NUMBER = String.raw`\b(?:0[xX][\da-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?)(?:[a-zA-Z]\w*)?\b`;
const WORD = String.raw`[A-Za-z_$][\w$]*`;
const LITERALS = words(C_LITERALS);

/** Fügt Text mit den Klassen c (Kommentar), s (Text), n (Zahl), k (Schlüsselwort) … an. */
function scan(code, re, classOf) {
  const frag = document.createDocumentFragment();
  let last = 0;
  for (const m of code.matchAll(re)) {
    if (!m[0]) continue;
    const cls = classOf(m, code);
    if (!cls) continue;
    if (m.index > last) frag.append(code.slice(last, m.index));
    frag.append(h(`span.hl-${cls}`, { text: m[0] }));
    last = m.index + m[0].length;
  }
  frag.append(code.slice(last));
  return frag;
}

function byFamily(code, family, keywords) {
  const f = FAMILIES[family];
  const parts = [`(?<c>${f.comment})`, `(?<s>${f.string})`];
  if (f.attr) parts.push(`(?<a>${f.attr})`);
  parts.push(`(?<n>${NUMBER})`, `(?<w>${WORD})`);
  const keys = words(keywords);
  return scan(code, new RegExp(parts.join('|'), 'gm'), (m, all) => {
    const g = m.groups;
    if (g.c) return 'c';
    if (g.s) return 's';
    if (g.a) return 'a';
    if (g.n) return 'n';
    const word = f.ignoreCase ? g.w.toLowerCase() : g.w;
    if (keys.has(word)) return 'k';
    if (LITERALS.has(word)) return 'n';
    const next = all[m.index + m[0].length];
    if (next === '(') return 'f';
    if (next === '!' && family === 'rust') return 'f';
    return /^[A-Z][a-z]/.test(word) ? 't' : null;
  });
}

const SPECIAL = {
  json: (code) => scan(code, /(?<c>\/\/.*)|(?<a>"(?:\\.|[^"\\\n])*"(?=\s*:))|(?<s>"(?:\\.|[^"\\\n])*"?)|(?<n>-?\b\d[\d.eE+-]*\b|\b(?:true|false|null)\b)/g,
    (m) => Object.keys(m.groups).find((k) => m.groups[k])),
  css: (code) => scan(code, /(?<c>\/\*[\s\S]*?(?:\*\/|$))|(?<s>"[^"\n]*"?|'[^'\n]*'?)|(?<k>@[\w-]+)|(?<n>#[\da-fA-F]{3,8}\b|-?\b\d*\.?\d+(?:[a-z]+\b|%)?)|(?<a>(?:--)?[\w-]+(?=\s*:[^:{]*[;}\n]))|(?<t>[.#][A-Za-z_][\w-]*)|(?<f>[\w-]+(?=\())/g,
    (m) => Object.keys(m.groups).find((k) => m.groups[k])),
  markup: (code) => scan(code, /(?<c><!--[\s\S]*?(?:-->|$))|(?<k><\/?[A-Za-z][\w:.-]*|\/?>|<[!?][\w-]+)|(?<s>"[^"]*"|'[^']*')|(?<a>[\w:@.-]+(?==["']))/g,
    (m) => Object.keys(m.groups).find((k) => m.groups[k])),
  diff: (code) => scan(code, /^(?:(?<a>@@.*)|(?<c>(?:diff|index|\+\+\+|---) .*|---$)|(?<ins>[+!].*)|(?<del>-.*))/gm,
    (m) => Object.keys(m.groups).find((k) => m.groups[k])),
  ansi,
};

/** Discords `ansi`-Blöcke: Fett, Unterstrichen, Schrift- und Hintergrundfarben. */
function ansi(code) {
  const frag = document.createDocumentFragment();
  let state = {};
  let last = 0;
  const put = (text) => {
    if (!text) return;
    const cls = Object.values(state).filter(Boolean).map((x) => `.ansi-${x}`).join('');
    frag.append(cls ? h(`span${cls}`, { text }) : text);
  };
  // eslint-disable-next-line no-control-regex
  for (const m of code.matchAll(/\u001b?\[((?:\d{1,3};?)*)m/g)) {
    if (!m[0].startsWith('\u001b')) continue;
    put(code.slice(last, m.index));
    last = m.index + m[0].length;
    for (const n of (m[1] || '0').split(';').map(Number)) {
      if (n === 0) state = {};
      else if (n === 1) state.bold = 'bold';
      else if (n === 4) state.line = 'under';
      else if (n >= 30 && n <= 37) state.fg = n;
      else if (n >= 40 && n <= 47) state.bg = n;
    }
  }
  put(code.slice(last));
  return frag;
}

/** Eingefärbter Code oder null, wenn die Sprache unbekannt ist. */
export function highlight(code, lang) {
  if (!lang || code.length > 20_000) return null;
  const id = lang.toLowerCase();
  const key = Object.hasOwn(LANGS, id) ? id : ALIASES[id];
  if (!key) return null;
  const [family, keywords] = LANGS[key];
  try {
    return SPECIAL[family] ? SPECIAL[family](code) : byFamily(code, family, keywords);
  } catch {
    return null; // lieber einfarbig als gar nicht
  }
}
