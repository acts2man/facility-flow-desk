#!/usr/bin/env python3
"""Fold the box-drawing character U+2500 to an ASCII hyphen, in SQL COMMENTS ONLY, and prove nothing else changed.

  ascii_fold.py fold  IN.sql OUT.sql   write OUT = IN with U+2500 -> '-', after checking the rule below; exit 1 if it fails
  ascii_fold.py check OLD.sql NEW.sql  only check that NEW is OLD folded (comment-only); exit 1 if not

HOW COMMENTS ARE STRIPPED (the same function runs on both files; nothing is guessed):
  a small SQL lexer that walks the text once and removes every `-- ...` comment up to (not including) the line break.
  It knows: '...' strings ('' escape; E'...' strings also accept backslash escapes), "..." identifiers, and dollar quotes
  $tag$ ... $tag$. Inside a dollar quote the text is CODE (a function body has comments too) unless the tag is `hint`, which
  holds plain text and is left alone. There are no /* */ comments in these files; the lexer refuses the file if it sees one.
THE RULE: (1) the only non-ASCII character in the old text is U+2500; (2) strip(old) and strip(new) are byte-identical;
(3) strip(old) contains no non-ASCII character at all, i.e. every U+2500 sat inside a comment; (4) new has zero non-ASCII.
"""
import re
import sys

DATA_TAGS = {"hint"}  # dollar-quote tags whose content is text, not code
TAG = re.compile(r"\$([A-Za-z_][A-Za-z_0-9]*)?\$")


def strip_comments(s: str) -> str:
    out = []
    i, n = 0, len(s)
    stack = []  # open dollar quotes: (tag, is_data)
    while i < n:
        c = s[i]
        if stack and stack[-1][1]:  # inside a data dollar quote: copy until its closing tag
            close = "$" + stack[-1][0] + "$"
            j = s.find(close, i)
            if j < 0:
                raise ValueError("unterminated data dollar quote")
            out.append(s[i:j + len(close)])
            i = j + len(close)
            stack.pop()
            continue
        if c == "-" and s.startswith("--", i):
            j = s.find("\n", i)
            i = n if j < 0 else j  # keep the line break
            continue
        if c == "/" and s.startswith("/*", i):
            raise ValueError("block comment found; the lexer does not handle it")
        if c == "'":
            esc = i > 0 and s[i - 1] in "Ee" and (i < 2 or not (s[i - 2].isalnum() or s[i - 2] == "_"))
            j = i + 1
            while True:
                if j >= n:
                    raise ValueError("unterminated string")
                if esc and s[j] == "\\":
                    j += 2
                    continue
                if s[j] == "'":
                    if j + 1 < n and s[j + 1] == "'":
                        j += 2
                        continue
                    break
                j += 1
            out.append(s[i:j + 1])
            i = j + 1
            continue
        if c == '"':
            j = s.find('"', i + 1)
            if j < 0:
                raise ValueError("unterminated identifier")
            out.append(s[i:j + 1])
            i = j + 1
            continue
        if c == "$" and (i == 0 or not (s[i - 1].isalnum() or s[i - 1] == "_")):
            m = TAG.match(s, i)
            if m:
                tag = m.group(1) or ""
                if stack and stack[-1][0] == tag and not stack[-1][1]:
                    stack.pop()  # closing tag of the code quote we are in
                else:
                    stack.append((tag, tag in DATA_TAGS))
                out.append(m.group(0))
                i = m.end()
                continue
        out.append(c)
        i += 1
    if stack:
        raise ValueError("unterminated dollar quote")
    return "".join(out)


def non_ascii(s: str):
    return sorted({hex(ord(ch)) for ch in s if ord(ch) > 127})


def verify(old: str, new: str):
    problems = []
    if non_ascii(old) not in ([], ["0x2500"]):
        problems.append(f"old text has non-ASCII other than U+2500: {non_ascii(old)}")
    so, sn = strip_comments(old), strip_comments(new)
    if so != sn:
        problems.append("comment-stripped old and new differ")
    if non_ascii(so):
        problems.append(f"non-ASCII outside a comment in the old text: {non_ascii(so)}")
    if non_ascii(new):
        problems.append(f"new text still has non-ASCII: {non_ascii(new)}")
    return problems, so, sn


def main(argv):
    if len(argv) != 4 or argv[1] not in ("fold", "check"):
        print(__doc__)
        return 2
    old = open(argv[2], encoding="utf-8", newline="").read()
    if argv[1] == "fold":
        new = old.replace("─", "-")
        problems, so, sn = verify(old, new)
        if problems:
            print("ascii_fold: refused:", "; ".join(problems), file=sys.stderr)
            return 1
        open(argv[3], "w", encoding="utf-8", newline="").write(new)
        return 0
    new = open(argv[3], encoding="utf-8", newline="").read()
    problems, so, sn = verify(old, new)
    if problems:
        print("ascii_fold: NOT comment-only:", "; ".join(problems))
        return 1
    print(f"comment-only: strip(old) == strip(new), {len(so.encode())} bytes each; new has 0 non-ASCII")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
