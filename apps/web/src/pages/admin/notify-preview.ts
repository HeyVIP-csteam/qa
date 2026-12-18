/** Telegram HTML of the mistake message, shown roughly as Telegram shows it (only its own tags), with example values. */
export function previewHtml(template: string, placeholders: { key: string }[], tags: string | null = null) {
  const example: Record<string, string> = {
    tags: tags ?? '',
    severity: 'Minor',
    date: '17-12-2026',
    agent: 'Example Agent',
    icx_name: 'Example',
    team: 'CX',
    team_type: 'Internal',
    currency: 'INR',
    brand: 'Crickex',
    subject: 'Late Reply',
    rule: 'Later replies within 3 minutes',
    rule_code: 'SOP-F1-008',
    remark: 'Reply took 4 min 10 s; the limit is 3 min.',
    chat_link: 'https://cs002.icxglobal.ai/…',
    qa_link: 'https://csteam-qa.pages.dev/monitoring/…',
    screenshot: 'https://prnt.sc/example',
    pic: 'Reviewer',
  };
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const known = new Set(placeholders.map((p) => p.key));
  return esc(template)
    .replace(/&lt;(\/?)(b|i|u|s|code)&gt;/g, '<$1$2>')
    .replace(/\{([a-z_]+)\}/g, (m, k: string) => (known.has(k) ? esc(example[k] ?? '') : m));
}
