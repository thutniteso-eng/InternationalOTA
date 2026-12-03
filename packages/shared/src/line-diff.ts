export interface LineDiffEntry {
  readonly kind: 'unchanged' | 'added' | 'removed';
  readonly text: string;
}

/**
 * Computes a simple LCS-based line diff between two multi-line text documents.
 */
export function computeLineDiff(beforeText: string, afterText: string): readonly LineDiffEntry[] {
  const a = beforeText.replace(/\r\n?/g, '\n').split('\n');
  const b = afterText.replace(/\r\n?/g, '\n').split('\n');
  const m = a.length;
  const n = b.length;

  const dp: number[][] = Array.from({ length: m + 1 }, () => Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) {
        dp[i]![j] = dp[i + 1]![j + 1]! + 1;
      } else {
        dp[i]![j] = Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
      }
    }
  }

  const result: LineDiffEntry[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      result.push({ kind: 'unchanged', text: a[i]! });
      i += 1;
      j += 1;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      result.push({ kind: 'removed', text: a[i]! });
      i += 1;
    } else {
      result.push({ kind: 'added', text: b[j]! });
      j += 1;
    }
  }
  while (i < m) {
    result.push({ kind: 'removed', text: a[i]! });
    i += 1;
  }
  while (j < n) {
    result.push({ kind: 'added', text: b[j]! });
    j += 1;
  }
  return result;
}
