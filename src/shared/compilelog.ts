import type { V3 } from './types';

export interface CompileLogIssue {
  level: 'error' | 'warn' | 'info';
  text: string;
  /** Source-space location if extracted from the compile log. */
  pos?: V3;
}

export interface CompileSummary {
  vbspSec?: number;
  vvisSec?: number;
  vradSec?: number;
  numPortals?: number;
  brushes?: string;
  brushSides?: string;
  entities?: string;
  displacements?: number;
  leaked: boolean;
  leakEntity?: string;
  issues: CompileLogIssue[];
}

function parseElapsed(text: string): number | undefined {
  const m = /(\d+)\s+minutes?,\s+(\d+)\s+seconds?\s+elapsed/i.exec(text);
  if (m) return Number(m[1]) * 60 + Number(m[2]);
  const s = /([\d.]+)\s+seconds?\s+elapsed/i.exec(text);
  if (s) return Number(s[1]);
  return undefined;
}

function parsePos(line: string): V3 | undefined {
  const m = /\(\s*([-+]?\d+(?:\.\d+)?)\s+([-+]?\d+(?:\.\d+)?)\s+([-+]?\d+(?:\.\d+)?)\s*\)/.exec(line);
  if (!m) return undefined;
  const v: V3 = [Number(m[1]), Number(m[2]), Number(m[3])];
  return v.every(Number.isFinite) ? v : undefined;
}

/**
 * Parses combined vbsp / vvis / vrad console output into a structured summary
 * with phase timings, Source map budget metrics, leak status, and clickable warnings/errors.
 */
export function parseCompileLog(raw: string): CompileSummary {
  const text = raw ?? '';
  const sections = text.split(/===\s*\[\d+\/\d+\]\s*/);
  let vbspSec: number | undefined;
  let vvisSec: number | undefined;
  let vradSec: number | undefined;
  for (const sec of sections) {
    if (/^vbsp/i.test(sec)) vbspSec = parseElapsed(sec);
    else if (/^vvis/i.test(sec)) vvisSec = parseElapsed(sec);
    else if (/^vrad/i.test(sec)) vradSec = parseElapsed(sec);
  }

  const numPortalsM = /numportals\s+(\d+)/i.exec(text);
  const brushesM = /^brushes\s+(\d+\/\d+)/im.exec(text);
  const sidesM = /^brushsides\s+(\d+\/\d+)/im.exec(text);
  const entsM = /^entdata\s+.*?(\d+\s*\/\s*\d+)/im.exec(text);
  const dispM = /BuildVisLeafs|displacement.*?(\d+)/i.exec(text);
  const dispCountM = /(\d+)\s+displacement/i.exec(text);
  const leakM = /\*\*\*\*\s*leaked\s*\*\*\*\*/i.test(text);
  const leakEntM = /Entity\s+([a-z0-9_]+)\s*\(([^)]+)\)\s+leaked!/i.exec(text);

  const issues: CompileLogIssue[] = [];
  const seen = new Set<string>();
  const push = (level: CompileLogIssue['level'], line: string, pos?: V3): void => {
    const clean = line.trim().slice(0, 220);
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    issues.push({ level, text: clean, ...(pos ? { pos } : {}) });
  };

  if (leakM) {
    const leakPos = leakEntM ? parsePos(`(${leakEntM[2]})`) : undefined;
    push('error', leakEntM ? `LEAK from entity "${leakEntM[1]}" at (${leakEntM[2]})` : 'LEAK: map is exposed to the void.', leakPos);
  }

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^error[:\s]|MAX_MAP_|areaportal.*doesn't touch two areas|LoadPortals: couldn't read|Can't open|Could not find/i.test(line)) {
      push('error', line, parsePos(line));
    } else if (/^warning[:\s]|zero area child patch|Bad surface extents|FindPortalSide|microbrush|displacement.*error|material .* not found|no such model/i.test(line)) {
      push('warn', line, parsePos(line));
    } else {
      const np = /numportals\s+(\d+)/i.exec(line);
      if (np && Number(np[1]) > 2500) {
        push('warn', `High numportals (${np[1]}) — consider turning decorative brushes into func_detail or adding Hint/Skip cuts.`);
      }
    }
  }

  return {
    ...(vbspSec !== undefined ? { vbspSec } : {}),
    ...(vvisSec !== undefined ? { vvisSec } : {}),
    ...(vradSec !== undefined ? { vradSec } : {}),
    ...(numPortalsM ? { numPortals: Number(numPortalsM[1]) } : {}),
    ...(brushesM ? { brushes: brushesM[1] } : {}),
    ...(sidesM ? { brushSides: sidesM[1] } : {}),
    ...(entsM ? { entities: entsM[1] } : {}),
    ...(dispCountM ? { displacements: Number(dispCountM[1]) } : dispM && dispM[1] ? { displacements: Number(dispM[1]) } : {}),
    leaked: leakM,
    ...(leakEntM ? { leakEntity: leakEntM[1] } : {}),
    issues
  };
}
