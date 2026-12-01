import type { HTMLAttributes } from 'react';
import clsx from 'clsx';

// ok = mint, bad = coral, warn = gold, v = violet, n = neutral
export type TagTone = 'ok' | 'bad' | 'warn' | 'v' | 'n';

interface TagProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: TagTone;
  /** A small coloured dot and plain text, for a status. Inside a table cell, a detail value or a status cell the dot look is automatic. */
  dot?: boolean;
}

export function Tag({ tone = 'n', dot, className, ...rest }: TagProps) {
  return <span className={clsx('tag', tone, dot && 'dot', className)} {...rest} />;
}
