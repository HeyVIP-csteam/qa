import { describe, expect, it } from 'vitest';
import { businessDay, customerUsernameFrom, looksLikeBot } from '../src';

describe('player username', () => {
  it('reads it from a form answer or a customer message', () => {
    const c = (content: string) => ({ sender: 'customer', content });
    expect(customerUsernameFrom([c('Form submitted\nPlease input your Betvisa Username: La4too\nSir please provide the screenshot')])).toBe('La4too');
    expect(customerUsernameFrom([c('hi'), c('my username : raj_123')])).toBe('raj_123');
    expect(customerUsernameFrom([{ sender: 'agent', content: 'Username: agent1' }, c('deposit not received')])).toBeNull();
    expect(customerUsernameFrom([c('Username afaq112233')])).toBe('afaq112233');
    expect(customerUsernameFrom([c('Username afaq112233 3k withdraw')])).toBe('afaq112233');
    expect(customerUsernameFrom([c('username is raj99')])).toBe('raj99');
    expect(customerUsernameFrom([c('I forgot my username please help')])).toBeNull();
  });
});

describe('business day and bots', () => {
  it('counts the day in GMT+8', () => {
    expect(businessDay('2026-12-16T16:01:00Z')).toBe('2026-12-17'); // 00:01 on 17 Dec in Taipei
    expect(businessDay('2026-12-16T15:59:00Z')).toBe('2026-12-16');
  });
  it('spots bot accounts', () => {
    expect(looksLikeBot('WORKFLOW_BOT', 'Workflow bot (no agent)')).toBe(true);
    expect(looksLikeBot('x', 'Autobots4')).toBe(true);
    expect(looksLikeBot('x', 'INR Genie Report')).toBe(true);
    expect(looksLikeBot('x', 'Abbott')).toBe(false);
    expect(looksLikeBot('x', 'Lavanya')).toBe(false);
  });
});

describe('details the customer already gave', () => {
  it('reads a one-word answer to a username question, and skips "ask for the ID" when details are given', async () => {
    const { customerGaveDetails, evaluateChat } = await import('../src');
    const msgs = [
      { seq: 1, sender: 'workflow', senderName: 'w', content: 'Please input your username', sentAt: '2026-12-07T08:40:00Z' },
      { seq: 2, sender: 'customer', senderName: 'c', content: 'malikmubashir11', sentAt: '2026-12-07T08:41:00Z' },
      { seq: 3, sender: 'customer', senderName: 'c', content: 'Withdrawal Pending', sentAt: '2026-12-07T08:42:00Z' },
      { seq: 4, sender: 'agent', senderName: 'a', content: 'Dear Sir, checking, please wait', sentAt: '2026-12-07T08:43:00Z' },
    ] as never[];
    expect(customerUsernameFrom(msgs)).toBe('malikmubashir11');
    expect(customerGaveDetails(msgs)).toBe(true);
    const rule = (skip: boolean) => ({
      id: 'r', ruleCode: 'SOP-F1-018', title: 'Ask for the withdrawal ID first', sopDefined: true, category: 'incorrect_process', severity: 'major',
      ruleType: 'trigger_response', definition: { triggers: ['withdrawal pending'], responses: ['withdrawal id'], withinAgentMessages: 3, skipIfDetailsGiven: skip }, recommendedReply: null,
    });
    const t = (await import('../src')).DEFAULT_QA_THRESHOLDS;
    expect(evaluateChat([rule(false)] as never, msgs, t).findings).toHaveLength(1);
    expect(evaluateChat([rule(true)] as never, msgs, t).findings).toHaveLength(0);
  });
});

describe('deposit form', () => {
  it('counts the form, a 12-digit UTR or a picture as details already given', async () => {
    const { customerGaveDetails } = await import('../src');
    const c = (content: string) => [{ seq: 1, sender: 'customer', senderName: 'c', content, sentAt: '2026-12-07T08:40:00Z' }] as never[];
    expect(customerGaveDetails(c('📋 Form submitted\nPlease enter the 12 digits UTR: 222268308000'))).toBe(true);
    expect(customerGaveDetails(c('my utr 222268308000'))).toBe(true);
    expect(customerGaveDetails(c('[image] https://x.test/slip.png'))).toBe(true);
    expect(customerGaveDetails(c('deposit not credited'))).toBe(false);
  });
});

describe('still connected check', () => {
  it('accepts the question in Roman Urdu', async () => {
    const { evaluateChat, DEFAULT_QA_THRESHOLDS } = await import('../src');
    const m = (seq: number, sender: string, content: string) => ({ seq, sender, senderName: sender, content, sentAt: `2026-12-07T07:5${seq}:00Z` });
    const rule = { id: 'r', ruleCode: 'SOP-F1-003', title: 'Ask "Are we still connected?" before closing', sopDefined: true, category: 'sop_violation', severity: 'minor', ruleType: 'required_phrase', definition: { phrases: ['are we still connected'], scope: 'if_customer_silent' }, recommendedReply: null };
    const chat = (q: string) => [m(1, 'workflow', 'Welcome'), m(2, 'customer', 'Withdrawal Pending'), m(3, 'agent', 'Hello sir, how can I help?'), m(4, 'agent', q), m(5, 'agent', 'Closing the chat, Shukriya!')];
    expect(evaluateChat([rule] as never, chat('Sorry sir apne koi jawab nhi dya. Kya ap abi bi connected hen?') as never, DEFAULT_QA_THRESHOLDS).findings).toHaveLength(0);
    expect(evaluateChat([rule] as never, chat('Please wait') as never, DEFAULT_QA_THRESHOLDS).findings.length).toBeGreaterThan(0);
  });
});

describe('asking for details', () => {
  it('counts asking for the deposit slip / TID / username as asking for the ID', async () => {
    const { evaluateChat, DEFAULT_QA_THRESHOLDS } = await import('../src');
    const m = (seq: number, sender: string, content: string) => ({ seq, sender, senderName: sender, content, sentAt: `2026-12-07T09:5${seq}:00Z` });
    const rule = { id: 'r', ruleCode: 'SOP-F1-018', title: 'Ask for the withdrawal ID first', sopDefined: true, category: 'incorrect_process', severity: 'major', ruleType: 'trigger_response', definition: { triggers: ['withdrawal pending'], responses: ['withdrawal id'], withinAgentMessages: 3, skipIfDetailsGiven: true }, recommendedReply: null };
    const chat = (a: string) => [m(1, 'customer', 'Withdrawal Pending'), m(2, 'customer', 'Sir abhi tak paisay nai ai'), m(3, 'agent', a), m(4, 'agent', 'Sir kya Ap Chat pr Majoood hn')];
    expect(evaluateChat([rule] as never, chat('Sir kindly apni deposit slip ka screenshot send kijiye, jis mein date, time aur TID ho.') as never, DEFAULT_QA_THRESHOLDS).findings).toHaveLength(0);
    expect(evaluateChat([rule] as never, chat('Please wait sir') as never, DEFAULT_QA_THRESHOLDS).findings).toHaveLength(1);
    // The player went quiet; the agent asked if they are still connected, then closed.
    const quiet = [m(1, 'customer', 'Withdrawal Pending'), m(2, 'agent', 'Hello sir, how can I help?'), m(3, 'agent', 'Sorry sir apne koi jawab nhi dya. Kya ap abi bi connected hen?'), m(4, 'agent', 'Chat close kar rahi hoon. Shukriya!')];
    expect(evaluateChat([rule] as never, quiet as never, DEFAULT_QA_THRESHOLDS).findings).toHaveLength(0);
  });
});

describe('spam check', () => {
  it('does not count voice messages, pictures or files as the same message', async () => {
    const { evaluateChat } = await import('../src');
    const a = (seq: number, content: string) => ({ seq, sender: 'agent', senderName: 'a', content, sentAt: `2026-12-07T09:1${seq}:00Z` });
    const rule = { id: 'r', ruleCode: 'SOP-F1-011', title: 'No spam', sopDefined: true, category: 'unprofessional_communication', severity: 'minor', ruleType: 'message_hygiene', definition: { checks: ['duplicate'], duplicateTimes: 3 }, recommendedReply: null };
    const t = (await import('../src')).DEFAULT_QA_THRESHOLDS;
    const media = [a(1, '[voice]'), a(2, '[attachment]'), a(3, '[voice]'), a(4, '[voice] https://x.test/a.ogg'), a(5, '[image] https://x.test/b.png')];
    expect(evaluateChat([rule] as never, media as never, t).findings).toHaveLength(0);
    const text = [a(1, 'Please wait'), a(2, 'Please wait'), a(3, 'Please wait')];
    expect(evaluateChat([rule] as never, text as never, t).findings).toHaveLength(1);
  });
});

describe('closing after no reply', () => {
  it('does not expect "anything else" when the agent asked if the customer is still connected and got no answer', async () => {
    const { evaluateChat, DEFAULT_QA_THRESHOLDS } = await import('../src');
    const m = (seq: number, sender: string, content: string) => ({ seq, sender, senderName: sender, content, sentAt: `2026-12-07T09:${10 + seq}:00Z` });
    const close = { id: 'c', ruleCode: 'SOP-F1-002', title: 'Ask anything else before closing', sopDefined: true, category: 'missing_closing', severity: 'minor', ruleType: 'required_phrase', definition: { phrases: ['anything else'], scope: 'last' }, recommendedReply: null };
    const chat = [
      m(1, 'customer', 'Sar aap Jo hai na hamari help karo'),
      m(2, 'agent', 'Sorry sir apne koi jawab nhi dya. Kya ap abi bi connected hen?'),
      m(3, 'agent', 'Dear Sir, ap reply nhi kr rhy, mujhy ya chat close krna ho gai. Shukriya!'),
    ];
    expect(evaluateChat([close] as never, chat as never, DEFAULT_QA_THRESHOLDS).findings).toHaveLength(0);
    // The customer answered after the check: the closing wording is expected again.
    const answered = [...chat.slice(0, 2), m(3, 'customer', 'yes'), m(4, 'agent', 'Thank you sir, bye')];
    expect(evaluateChat([close] as never, answered as never, DEFAULT_QA_THRESHOLDS).findings).toHaveLength(1);
  });
});

describe('wait while checking', () => {
  it('counts "please give us a moment" as asking to wait', async () => {
    const { evaluateChat, DEFAULT_QA_THRESHOLDS } = await import('../src');
    const m = (seq: number, sender: string, content: string) => ({ seq, sender, senderName: sender, content, sentAt: `2026-12-10T04:4${seq % 10}:00Z` });
    const steps = [
      { label: 'Ask the customer to wait', phrases: ['please wait', 'give us a moment', 'let me check'] },
      { label: 'Come back after checking', phrases: ['thank you for your patience'] },
    ];
    const rule = { id: 'r', ruleCode: 'SOP-F1-009', title: 'Tell the customer to wait while checking', sopDefined: true, category: 'poor_customer_handling', severity: 'minor', ruleType: 'sequence', definition: { steps }, recommendedReply: null };
    const chat = [m(1, 'customer', 'paisa nahi aaya'), m(2, 'agent', 'Sir, please give us a moment. I’ll check this for you.'), m(3, 'agent', 'We thank you for your patience and understanding!')];
    expect(evaluateChat([rule] as never, chat as never, DEFAULT_QA_THRESHOLDS).findings).toHaveLength(0);
  });
});

describe('money rules (10 Dec 2026)', () => {
  const m = (seq: number, sender: string, content: string) => ({ seq, sender, senderName: sender, content, sentAt: `2026-12-10T05:0${seq % 10}:00Z` });
  it('never guarantee: telling the usual time is fine, a guarantee is not', async () => {
    const { evaluateChat, DEFAULT_QA_THRESHOLDS } = await import('../src');
    const rule = { id: 'a', ruleCode: 'SOP-F1-019', title: 'Never guarantee when money arrives', sopDefined: true, category: 'wrong_information', severity: 'major', ruleType: 'forbidden_phrase', definition: { phrases: ['guaranteed', '100% today', 'pakka aa jayega'], scope: 'any', ignoreNegated: true }, recommendedReply: null };
    const run = (t: string) => evaluateChat([rule] as never, [m(1, 'customer', 'withdrawal pending'), m(2, 'agent', t)] as never, DEFAULT_QA_THRESHOLDS).findings.length;
    expect(run('Sir, it will be credited within 24 hours, please wait patiently.')).toBe(0);
    expect(run('It may take 4-5 working days, we cannot guarantee the exact time.')).toBe(0);
    expect(run('Sir it is guaranteed, you will get it.')).toBe(1);
    expect(run('Sir pakka aa jayega aaj.')).toBe(1);
  });
  it('money did not arrive: refresh, proof or waiting time all count as a next step', async () => {
    const { evaluateChat, DEFAULT_QA_THRESHOLDS } = await import('../src');
    const rule = { id: 'b', ruleCode: 'SOP-F1-016', title: 'Give the next step when money did not arrive', sopDefined: true, category: 'incorrect_process', severity: 'major', ruleType: 'trigger_response', definition: { triggers: ['paisa nahi aaya', 'withdrawal not received'], responses: ['refresh', 'check your balance', 'utr', 'bank statement', 'within 24 hours', 'working days', 'please wait'], withinAgentMessages: 3, skipIfDetailsGiven: true }, recommendedReply: null };
    const run = (t: string) => evaluateChat([rule] as never, [m(1, 'customer', 'Sir paisa nahi aaya'), m(2, 'agent', t), m(3, 'agent', 'Anything else?')] as never, DEFAULT_QA_THRESHOLDS).findings.length;
    expect(run('Sir please refresh the page and check your balance.')).toBe(0);
    expect(run('Sir please share your bank statement.')).toBe(0);
    expect(run('Sir it will be credited within 24 hours, please wait.')).toBe(0);
    expect(run('Ok sir.')).toBe(1);
  });
});

describe('greeting in any language, anywhere', () => {
  it('counts a Kannada welcome, and a greeting after the first reply', async () => {
    const { evaluateChat, DEFAULT_QA_THRESHOLDS } = await import('../src');
    const m = (seq: number, sender: string, content: string) => ({ seq, sender, senderName: sender, content, sentAt: `2026-12-10T03:2${seq % 10}:00Z` });
    const rule = { id: 'g', ruleCode: 'SOP-F1-001', title: 'Send a greeting / welcome message', sopDefined: true, category: 'missing_greeting', severity: 'minor', ruleType: 'required_phrase', definition: { phrases: ['hello', 'welcome', 'ಸ್ವಾಗತ'], scope: 'any' }, recommendedReply: null };
    const run = (...a: string[]) => evaluateChat([rule] as never, [m(1, 'customer', 'Other'), ...a.map((t, i) => m(i + 2, 'agent', t))] as never, DEFAULT_QA_THRESHOLDS).findings.length;
    expect(run('🎮 ಸ್ವಾಗತ ಆಟಗಾರರೇ! ನೀವು ನಮ್ಮ ಲೈವ್ ಚಾಟ್ ಸೇವೆಗೆ ಬಂದಿದ್ದೀರಿ.')).toBe(0);
    expect(run('Sir please share your ID', 'Hello sir, welcome!')).toBe(0);
    expect(run('Sir please share your ID')).toBe(1);
  });
});

describe('rude player and closing after no reply', () => {
  const m = (seq: number, sender: string, content: string) => ({ seq, sender, senderName: sender, content, sentAt: `2026-12-10T03:4${seq % 10}:00Z` });
  it('a Kannada warning within 3 replies counts', async () => {
    const { evaluateChat, DEFAULT_QA_THRESHOLDS } = await import('../src');
    const rule = { id: 'w', ruleCode: 'SOP-F1-013', title: 'Warn the player who uses rude words', sopDefined: true, category: 'incorrect_process', severity: 'major', ruleType: 'trigger_response', definition: { triggers: ['fuck off'], responses: ['warning', 'ಅವಹೇಳನಕಾರಿ', 'ಮ್ಯೂಟ್'], withinAgentMessages: 3 }, recommendedReply: null };
    const chat = [m(1, 'customer', 'Fuck off'), m(2, 'agent', 'Sari sir, Telegram'), m(3, 'agent', 'Please contact us via https://t.me/CrickexIndia'), m(4, 'agent', 'ಚಾಟ್‌ನಲ್ಲಿ ಅವಹೇಳನಕಾರಿ ಭಾಷೆಯನ್ನು ಬಳಸಿದರೆ, ಚಾಟ್‌ರೂಮ್ ಮ್ಯೂಟ್ ಆಗಬಹುದು')];
    expect(evaluateChat([rule] as never, chat as never, DEFAULT_QA_THRESHOLDS).findings).toHaveLength(0);
  });
  it('"you are no longer responding, I will end this chat" counts as closing after no reply', async () => {
    const { evaluateChat, DEFAULT_QA_THRESHOLDS } = await import('../src');
    const rule = { id: 'c', ruleCode: 'SOP-F1-002', title: 'Ask "anything else" before closing', sopDefined: true, category: 'missing_closing', severity: 'minor', ruleType: 'required_phrase', definition: { phrases: ['anything else'], scope: 'last' }, recommendedReply: null };
    const chat = [m(1, 'customer', 'hi'), m(2, 'agent', 'Hello sir'), m(3, 'customer', '....'), m(4, 'agent', 'As it seems like you’re no longer responding, I’ll end this chat session.')];
    expect(evaluateChat([rule] as never, chat as never, DEFAULT_QA_THRESHOLDS).findings).toHaveLength(0);
  });
});

describe('asking the player to explain the problem', () => {
  it('counts as a next step after a workflow option like "Withdrawal Pending"', async () => {
    const { evaluateChat, DEFAULT_QA_THRESHOLDS } = await import('../src');
    const m = (seq: number, sender: string, content: string) => ({ seq, sender, senderName: sender, content, sentAt: `2026-12-09T10:5${seq % 10}:00Z` });
    const rule = { id: 'b', ruleCode: 'SOP-F1-016', title: 'Give the next step when money did not arrive', sopDefined: true, category: 'incorrect_process', severity: 'major', ruleType: 'trigger_response', definition: { triggers: ['withdrawal pending'], responses: ['refresh', 'utr', 'tafseel', 'btain'], withinAgentMessages: 3, skipIfDetailsGiven: true }, recommendedReply: null };
    const chat = [m(1, 'customer', 'Withdrawal Pending'), m(2, 'agent', 'Assalam o alaikum sir'), m(3, 'agent', 'sir kindly tafseel me batayen mai apki kya madad kar sakta hun ?'), m(4, 'customer', 'Holo'), m(5, 'agent', 'Sir kindly mujhe Ap apna issue tafseel se btain')];
    expect(evaluateChat([rule] as never, chat as never, DEFAULT_QA_THRESHOLDS).findings).toHaveLength(0);
  });
});

describe('sir in any language', () => {
  it('counts the Urdu "سر"', async () => {
    const { evaluateChat, DEFAULT_QA_THRESHOLDS } = await import('../src');
    const m = (seq: number, sender: string, content: string) => ({ seq, sender, senderName: sender, content, sentAt: `2026-12-10T05:2${seq % 10}:00Z` });
    const rule = { id: 's', ruleCode: 'SOP-F1-004', title: 'Address the customer as sir / dear / madam', sopDefined: true, category: 'unprofessional_communication', severity: 'minor', ruleType: 'required_phrase', definition: { phrases: ['sir', 'dear', 'ji', 'سر', 'जी'], scope: 'any' }, recommendedReply: null };
    const run = (t: string) => evaluateChat([rule] as never, [m(1, 'customer', 'Withdrawal'), m(2, 'agent', t)] as never, DEFAULT_QA_THRESHOLDS).findings.length;
    expect(run('ہیلو سر ، ہمارے لائیو چیٹ سپورٹ میں خوش آمدید! 👋')).toBe(0);
    expect(run('Namaste ji, kaise madad karun?')).toBe(0);
    expect(run('Ok')).toBe(1);
  });
});

describe('closing with an unnamed second agent', () => {
  it('is not judged on the welcome', async () => {
    const { evaluateChat, DEFAULT_QA_THRESHOLDS } = await import('../src');
    const m = (seq: number, sender: string, content: string, senderName = sender) => ({ seq, sender, senderName, content, sentAt: `2026-12-10T05:2${seq % 10}:00Z` });
    const rule = { id: 'c', ruleCode: 'SOP-F1-002', title: 'Ask "anything else" before closing', sopDefined: true, category: 'missing_closing', severity: 'minor', ruleType: 'required_phrase', definition: { phrases: ['anything else'], scope: 'last' }, recommendedReply: null };
    const chat = [m(1, 'customer', 'Bonus'), m(2, 'agent', 'Hello sir, welcome to live chat'), m(3, 'customer', 'Cancel my bonus'), m(4, 'system', 'Sir, kya hm aapki kuch aur madad kar sakty hain?', 'Unknown sender')];
    expect(evaluateChat([rule] as never, chat as never, DEFAULT_QA_THRESHOLDS).findings.length).toBe(0);
    expect(evaluateChat([rule] as never, chat.slice(0, 3) as never, DEFAULT_QA_THRESHOLDS).findings.length).toBe(1);
  });
});

describe('welcome sent by the workflow', () => {
  it('counts when the rule allows it', async () => {
    const { evaluateChat, DEFAULT_QA_THRESHOLDS } = await import('../src');
    const m = (seq: number, sender: string, content: string) => ({ seq, sender, senderName: sender, content, sentAt: `2026-12-10T01:1${seq % 10}:00Z` });
    const rule = (autoCounts: boolean) => ({ id: 'g', ruleCode: 'SOP-F1-001', title: 'Send a greeting / welcome message', sopDefined: true, category: 'missing_greeting', severity: 'minor', ruleType: 'required_phrase', definition: { phrases: ['hello', 'welcome'], scope: 'any', autoCounts }, recommendedReply: null });
    const chat = [m(1, 'customer', 'Sir usdt deposit problem'), m(3, 'workflow', '👋 Welcome to Crickex India Telegram Support! How may I assist you today?'), m(5, 'agent', 'Could you please tell me more about your query?')];
    expect(evaluateChat([rule(true)] as never, chat as never, DEFAULT_QA_THRESHOLDS, { channel: 'telegram' }).findings.length).toBe(0);
    expect(evaluateChat([rule(true)] as never, chat as never, DEFAULT_QA_THRESHOLDS, { channel: 'livechat' }).findings.length).toBe(1);
    expect(evaluateChat([rule(false)] as never, chat as never, DEFAULT_QA_THRESHOLDS).findings.length).toBe(1);
  });
});

describe('withdrawal ID rule with username / ID', () => {
  it('is met by the player giving them or the agent asking for them', async () => {
    const { evaluateChat, DEFAULT_QA_THRESHOLDS } = await import('../src');
    const m = (seq: number, sender: string, content: string) => ({ seq, sender, senderName: sender, content, sentAt: `2026-12-10T05:3${seq % 10}:00Z` });
    const rule = { id: 'w', ruleCode: 'SOP-F1-018', title: 'Ask for the withdrawal ID first', sopDefined: true, category: 'incorrect_process', severity: 'major', ruleType: 'trigger_response', definition: { triggers: ['withdrawal'], responses: ['withdrawal id', 'username', 'id'], withinAgentMessages: 3, skipIfDetailsGiven: true }, recommendedReply: null };
    const run = (msgs: ReturnType<typeof m>[]) => evaluateChat([rule] as never, msgs as never, DEFAULT_QA_THRESHOLDS).findings.length;
    expect(run([m(1, 'customer', 'withdrawal not received, my username is rahul_77 id 5567321'), m(2, 'agent', 'Please wait sir, checking')])).toBe(0);
    expect(run([m(1, 'customer', 'withdrawal pending'), m(2, 'agent', 'Sir apna username aur ID bhejein')])).toBe(0);
    expect(run([m(1, 'customer', 'withdrawal pending'), m(2, 'agent', 'Please wait sir')])).toBe(1);
  });
});

describe('closing followed by a stray short reply', () => {
  it('still finds "anything else"', async () => {
    const { evaluateChat, DEFAULT_QA_THRESHOLDS } = await import('../src');
    const m = (seq: number, sender: string, content: string) => ({ seq, sender, senderName: sender, content, sentAt: `2026-12-08T16:1${seq % 10}:00Z` });
    const rule = { id: 'c2', ruleCode: 'SOP-F1-002', title: 'Ask "anything else" before closing', sopDefined: true, category: 'missing_closing', severity: 'minor', ruleType: 'required_phrase', definition: { phrases: ['anything else', 'kuch aur madad'], scope: 'last' }, recommendedReply: null };
    const chat = [
      m(1, 'customer', 'deposit issue'),
      m(3, 'agent', 'Sir, system filhal maintenance mei hai, 1 se 2 ghante baad dobara rabta kr k'),
      m(4, 'agent', 'Sir, kya hm aapki kuch aur Madad kar sakty hain? Koi b Issue ho ap Kindly Hm sa Contact kar sakty hain'),
      m(5, 'agent', '.tha'),
      m(6, 'agent', 'ہم سے رابطہ کرنے کے لئے آپ کا شکریہ سر 🎮 آپ کی درخواست کو مکمل کر دیا گیا ہے'),
    ];
    expect(evaluateChat([rule] as never, chat as never, DEFAULT_QA_THRESHOLDS).findings.length).toBe(0);
  });
});

describe('first warning without the words "first warning"', () => {
  it('counts the abusive-language warning as step 1', async () => {
    const { evaluateChat, DEFAULT_QA_THRESHOLDS } = await import('../src');
    const m = (seq: number, sender: string, content: string) => ({ seq, sender, senderName: sender, content, sentAt: `2026-12-08T05:${10 + seq}:00Z` });
    const steps = [{ label: 'Step 1', phrases: ['first warning', 'abusive language', 'muted or closed'] }, { label: 'Step 2', phrases: ['second warning'] }, { label: 'Step 3', phrases: ['third warning'] }];
    const rule = { id: 'wq', ruleCode: 'SOP-F2-001', title: 'Warnings in order', sopDefined: true, category: 'incorrect_process', severity: 'major', ruleType: 'sequence', definition: { steps }, recommendedReply: null };
    const run = (msgs: ReturnType<typeof m>[]) => evaluateChat([rule] as never, msgs as never, DEFAULT_QA_THRESHOLDS).findings.length;
    expect(run([m(1, 'customer', 'abe'), m(2, 'agent', 'Sir, please be advised that using abusive language may result in this chat being automatically muted or closed.'), m(3, 'customer', 'abe'), m(4, 'agent', 'Sir, this is your second warning. The use of any abusive language is strictly prohibited.')])).toBe(0);
    expect(run([m(1, 'customer', 'abe'), m(2, 'agent', 'Sir, this is your second warning. The use of any abusive language is strictly prohibited.')])).toBe(1);
  });
});

describe('rude words after three warnings', () => {
  it('need no new warning', async () => {
    const { evaluateChat, DEFAULT_QA_THRESHOLDS } = await import('../src');
    const m = (seq: number, sender: string, content: string) => ({ seq, sender, senderName: sender, content, sentAt: `2026-12-06T01:${10 + seq}:00Z` });
    const rule = { id: 'wr', ruleCode: 'SOP-F1-013', title: 'Warn the player who uses rude words', sopDefined: true, category: 'incorrect_process', severity: 'major', ruleType: 'trigger_response', definition: { triggers: ['fuck off', 'mother fucker'], responses: ['گالی', 'وارننگ'], withinAgentMessages: 3 }, recommendedReply: null };
    const chat = [
      m(1, 'customer', 'Mother fucker'), m(2, 'agent', 'جناب، چیٹ میں گالی گلوچ کے استعمال کے نتیجے میں چیٹ روم بند ہو سکتا ہے'),
      m(3, 'customer', 'Mother fucker'), m(4, 'agent', 'جناب یہ آپ کی دوسری وارننگ ہے'),
      m(5, 'customer', 'Mother fucker'), m(6, 'agent', 'جناب، جیسا کہ آپ کو پچھلی دو وارننگیں موصول ہوئی ہیں، میں چیٹ روم بند کر دوں گا'),
      m(7, 'customer', 'fuck off'), m(8, 'agent', 'Thank you'),
    ];
    expect(evaluateChat([rule] as never, chat as never, DEFAULT_QA_THRESHOLDS).findings.length).toBe(0);
  });
});

describe('premature closing and wrong brand', () => {
  const m = (seq: number, sender: string, content: string, min: number, sec = 0) => ({ seq, sender, senderName: sender, content, sentAt: new Date(Date.UTC(2026, 11, 12, 3, min, sec)).toISOString() });
  it('flags closing within 2 minutes with no reply, not after a reply', async () => {
    const { evaluateChat, DEFAULT_QA_THRESHOLDS } = await import('../src');
    const rule = { id: 'ec', ruleCode: 'SOP-F1-030', title: 'Do not close the chat too early', sopDefined: true, category: 'missing_closing', severity: 'minor', ruleType: 'message_hygiene', definition: { checks: ['early_close'], minCloseMinutes: 2 }, recommendedReply: null };
    const run = (msgs: ReturnType<typeof m>[]) => evaluateChat([rule] as never, msgs as never, DEFAULT_QA_THRESHOLDS).findings.length;
    expect(run([m(1, 'customer', 'deposit', 0), m(2, 'agent', 'Can I help you with anything else?', 1), m(3, 'system', '[system_notification]', 1, 40)])).toBe(1);
    expect(run([m(1, 'customer', 'deposit', 0), m(2, 'agent', 'Are you still connected with us?', 1), m(3, 'system', '[system_notification]', 4)])).toBe(0);
    expect(run([m(1, 'customer', 'deposit', 0), m(2, 'agent', 'Anything else?', 1), m(3, 'customer', 'no thanks', 1, 20), m(4, 'system', '[system_notification]', 1, 30)])).toBe(0);
  });
  it('flags another brand in a Crickex chat', async () => {
    const { evaluateChat, DEFAULT_QA_THRESHOLDS } = await import('../src');
    const rule = { id: 'wb', ruleCode: 'SOP-F1-031', title: 'Share only the chat\'s own brand', sopDefined: true, category: 'wrong_information', severity: 'major', ruleType: 'message_hygiene', definition: { checks: ['wrong_brand'] }, recommendedReply: null };
    const run = (t: string) => evaluateChat([rule] as never, [m(1, 'customer', 'deposit', 0), m(2, 'agent', t, 1)] as never, DEFAULT_QA_THRESHOLDS, { brand: 'Crickex India' }).findings.length;
    expect(run('Please click on this link - https://ingo1.com/cxinte')).toBe(0);
    expect(run('Please click on this link - https://ingo1.com/mpinte')).toBe(1);
    expect(run('Welcome to Mostplay support!')).toBe(1);
    expect(run('Thank you for choosing Crickex')).toBe(0);
  });
});

describe('premature closing with a closing notice', () => {
  const m = (seq: number, sender: string, content: string, min: number, sec = 0) => ({ seq, sender, senderName: sender, content, sentAt: new Date(Date.UTC(2026, 11, 12, 0, min, sec)).toISOString() });
  it('measures from the question to the closing notice', async () => {
    const { evaluateChat, DEFAULT_QA_THRESHOLDS } = await import('../src');
    const rule = { id: 'ec', ruleCode: 'SOP-F1-020', title: 'Do not close the chat too early', sopDefined: true, category: 'missing_closing', severity: 'minor', ruleType: 'message_hygiene', definition: { checks: ['early_close'], minCloseMinutes: 1 }, recommendedReply: null };
    const run = (msgs: ReturnType<typeof m>[]) => evaluateChat([rule] as never, msgs as never, DEFAULT_QA_THRESHOLDS).findings.length;
    const ask = 'Kya main aapki kisi aur tarah se madad kar sakta hoon?';
    const notice = 'Main dekh sakta hoon ki aap kaafi samay se away hain, isliye main ab hamara chat session close kar raha hoon. Lekin agar aapke koi aur sawaal hain, toh mere colleagues aur main aapki madad ke liye yahan maujood hain.';
    expect(run([m(1, 'customer', 'withdrawal', 20), m(2, 'agent', ask, 29), m(3, 'agent', notice, 31), m(4, 'system', '[system_notification]', 31, 5)])).toBe(0);
    expect(run([m(1, 'customer', 'withdrawal', 20), m(2, 'agent', ask, 29), m(3, 'agent', notice, 29, 30), m(4, 'system', '[system_notification]', 29, 35)])).toBe(1);
  });
});

describe('wrong brand in a link', () => {
  it('flags another brand\'s domain in a Darazplay chat, not its own', async () => {
    const { evaluateChat, DEFAULT_QA_THRESHOLDS } = await import('../src');
    const m = (seq: number, sender: string, content: string) => ({ seq, sender, senderName: sender, content, sentAt: `2026-12-17T01:0${seq}:00Z` });
    const rule = { id: 'wb2', ruleCode: 'SOP-F1-021', title: "Share only the chat's own brand", sopDefined: true, category: 'wrong_information', severity: 'major', ruleType: 'message_hygiene', definition: { checks: ['wrong_brand'] }, recommendedReply: null };
    const run = (brand: string, t: string) => evaluateChat([rule] as never, [m(1, 'customer', 'testing'), m(2, 'agent', t)] as never, DEFAULT_QA_THRESHOLDS, { brand }).findings.length;
    expect(run('Darazplay Pakistan', 'Form ke lie is link par click karen: https://www.superbajiply.com/pkr')).toBe(1);
    expect(run('Darazplay Pakistan', 'Visit https://www.darazplay.com/pkr')).toBe(0);
    expect(run('Heybaji Pakistan', 'Welcome to Heybaji support')).toBe(0);
    expect(run('Crickex India', 'link: https://ingo1.com/cxinte')).toBe(0);
  });

  it("flags another brand's app link by its code later in the link (…/download/dp/dp.apk is Darazplay)", async () => {
    const { evaluateChat, DEFAULT_QA_THRESHOLDS } = await import('../src');
    const m = (seq: number, sender: string, content: string) => ({ seq, sender, senderName: sender, content, sentAt: `2026-12-29T04:0${seq}:00Z` });
    const rule = { id: 'wb4', ruleCode: 'SOP-F1-021', title: "Share only the chat's own brand", sopDefined: true, category: 'wrong_information', severity: 'major', ruleType: 'message_hygiene', definition: { checks: ['wrong_brand'] }, recommendedReply: null };
    const run = (brand: string, t: string) => evaluateChat([rule] as never, [m(1, 'customer', 'app link?'), m(2, 'agent', t)] as never, DEFAULT_QA_THRESHOLDS, { brand }).findings;
    const hit = run('Superbaji Pakistan', 'Sir ji kindly nichy diye gay link se hmari App Download kr lijiye.\n\nLink: https://img.d4040p.com/download/dp/dp.apk');
    expect(hit).toHaveLength(1);
    expect(hit[0]!.reason).toMatch(/Darazplay/);
    expect(run('Darazplay Pakistan', 'Link: https://img.d4040p.com/download/dp/dp.apk')).toHaveLength(0);
    expect(run('Superbaji Pakistan', 'Link: https://img.d4040p.com/download/mp.apk')).toHaveLength(1);
    // Letters that only contain a code are not the code.
    expect(run('Superbaji Pakistan', 'Link: https://img.d4040p.com/download/dpkr/update.apk')).toHaveLength(0);
  });

  it('knows every brand the agents handle (seen in ICX), not only the listed ones', async () => {
    const { evaluateChat, DEFAULT_QA_THRESHOLDS, brandBase } = await import('../src');
    const m = (seq: number, sender: string, content: string) => ({ seq, sender, senderName: sender, content, sentAt: `2026-12-17T01:0${seq}:00Z` });
    const rule = { id: 'wb3', ruleCode: 'SOP-F1-021', title: "Share only the chat's own brand", sopDefined: true, category: 'wrong_information', severity: 'major', ruleType: 'message_hygiene', definition: { checks: ['wrong_brand'] }, recommendedReply: null };
    const knownBrands = ['SBJ66 Pakistan', 'KV8 Pakistan', 'JeetWin Pakistan', 'Darazplay Pakistan', 'Superbaji Pakistan', 'Welcome', 'Live Chat Support'];
    const run = (brand: string, t: string) => evaluateChat([rule] as never, [m(1, 'customer', 'hi'), m(2, 'agent', t)] as never, DEFAULT_QA_THRESHOLDS, { brand, knownBrands }).findings.length;
    expect(brandBase('SBJ66 Pakistan')).toBe('SBJ66');
    // An SBJ66 chat is now checked: another brand's link is a mistake, its own is not.
    expect(run('SBJ66 Pakistan', 'Form: https://www.superbajiply.com/pkr')).toBe(1);
    expect(run('SBJ66 Pakistan', 'Welcome to SBJ66, visit https://www.sbj66.com/pkr')).toBe(0);
    // Other brands are found in other chats too.
    expect(run('Darazplay Pakistan', 'Please use JeetWin app')).toBe(1);
    expect(run('Darazplay Pakistan', 'Download from https://jeetwin.com/app')).toBe(1);
    expect(run('Darazplay Pakistan', 'KV8 par login karein')).toBe(1);
    expect(run('KV8 Pakistan', 'KV8 par login karein')).toBe(0);
    // An ICX brand that is an everyday word is not a brand.
    expect(run('Crickex India', 'Welcome to Crickex! How can I help? Live chat support is here.')).toBe(0);
    // "Welcome" in ICX is Jeetway (links JWY / JW): "welcome" is just a greeting.
    expect(brandBase('Welcome Pakistan')).toBe('Jeetway');
    expect(run('Welcome Pakistan', 'Welcome to Jeetway! Link: https://pkgo1.com/JWYPKR')).toBe(0);
    expect(run('Crickex India', 'Welcome to Crickex')).toBe(0);
    expect(run('Darazplay Pakistan', 'Link: https://pkgo1.com/JWYPKR')).toBe(1);
    expect(run('Darazplay Pakistan', 'Please use Jeetway')).toBe(1);
    expect(run('Welcome Pakistan', 'Link: https://pkgo1.com/SBJ66PKR')).toBe(1);
    // Brand links: pkgo1.com/<brand><currency>.
    expect(run('SBJ66 Pakistan', 'Link: https://pkgo1.com/SBJ66PKR')).toBe(0);
    expect(run('Darazplay Pakistan', 'Link: https://pkgo1.com/SBJ66PKR')).toBe(1);
    expect(run('Darazplay Pakistan', 'Link: https://pkgo1.com/KV8PKR')).toBe(1);
    expect(run('KV8 Pakistan', 'Link: https://pkgo1.com/KV8PKR')).toBe(0);
    expect(run('JeetWin Pakistan', 'Link: https://pkgo1.com/JEETWINPKR')).toBe(0);
  });
});

describe('close-chat message after "still connected"', () => {
  const m = (seq: number, sender: string, content: string, min: number) => ({ seq, sender, senderName: sender, content, sentAt: new Date(Date.UTC(2026, 11, 17, 4, min)).toISOString() });
  const close = 'Sir, as you have received the previous two warnings, I will temporarily close the chatroom. Please understand that communication in the chatroom must follow basic courtesy and norms. If you have any other questions or need assistance, you can reopen the chatroom, and we will be happy to assist you.';
  const chat = [m(1, 'customer', 'form fill kiya', 50), m(2, 'agent', 'Sir, are you still connected with us?', 57), m(3, 'agent', close, 60), m(4, 'system', '[system_notification]', 60)];
  it('is the close, not an early close', async () => {
    const { evaluateChat, DEFAULT_QA_THRESHOLDS } = await import('../src');
    const rule = { id: 'ec', ruleCode: 'SOP-F1-020', title: 'Do not close the chat too early', sopDefined: true, category: 'missing_closing', severity: 'minor', ruleType: 'message_hygiene', definition: { checks: ['early_close'], minCloseMinutes: 1 }, recommendedReply: null };
    expect(evaluateChat([rule] as never, chat as never, DEFAULT_QA_THRESHOLDS).findings.length).toBe(0);
  });
  it('is not a warning out of order when no warning was given', async () => {
    const { evaluateChat, DEFAULT_QA_THRESHOLDS } = await import('../src');
    const steps = [{ label: 'Step 1', phrases: ['first warning'] }, { label: 'Step 2', phrases: ['second warning'] }, { label: 'Step 3', phrases: ['previous two warnings'] }];
    const rule = (lastAloneOk: boolean) => ({ id: 'wq', ruleCode: 'SOP-F2-001', title: 'Warnings in order', sopDefined: true, category: 'incorrect_process', severity: 'major', ruleType: 'sequence', definition: { steps, lastAloneOk }, recommendedReply: null });
    expect(evaluateChat([rule(true)] as never, chat as never, DEFAULT_QA_THRESHOLDS).findings.length).toBe(0);
    expect(evaluateChat([rule(false)] as never, chat as never, DEFAULT_QA_THRESHOLDS).findings.length).toBe(1);
  });
});
