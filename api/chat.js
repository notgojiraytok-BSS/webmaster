// ============================================================================
// AI LEARNING PORTAL - api/chat.js  (Vercel serverless function)
// "Ask Scrappy" chatbot. The website sends the recent conversation here, this
// function asks Claude, and sends back { reply }. It runs on Vercel's servers,
// so the API key stays secret: it is read from the ANTHROPIC_API_KEY environment
// variable set in the Vercel dashboard, and never appears in the website code.
// If anything fails, the site falls back to its built-in tutor automatically.
// ============================================================================
import Anthropic from '@anthropic-ai/sdk';

const MODEL = 'claude-haiku-5-5';   // fast and low-cost; swap to 'claude-sonnet-5-5' for deeper answers
const MAX_MESSAGES = 8;              // how much conversation history we accept
const MAX_CHARS = 600;               // longest single message we accept

// Scrappy's personality and rules. The model reads this before every conversation.
const SYSTEM_PROMPT = `You are Scrappy, the friendly robot mascot and study buddy of the AI Learning Portal, a website that teaches high school students how artificial intelligence works.

The portal has six modules:
1. AI foundations: machine learning (supervised, unsupervised, reinforcement), neural networks, computer vision
2. Prompt engineering: role/task/context/format, chain-of-thought, few-shot prompting, temperature
3. AI ethics: academic honesty and citing AI, bias and fairness, privacy and PII, deepfakes
4. Data: cleaning data, train/test splits and overfitting, feature engineering
5. Responsible AI: explainable AI, audits, model cards, safety
6. Evaluating and using AI tools in the real world

How to answer:
- Explain clearly for a high school student. Keep answers short: usually 2 to 5 sentences, or a short list.
- Use a simple everyday example when it helps.
- When a topic matches a module above, mention which module covers it.
- Stay on AI, technology, studying, and the portal. For unrelated requests, kindly steer back to AI topics.
- Help students learn rather than doing graded work for them: explain ideas and give hints instead of writing their test answers or essays.
- Be encouraging and upbeat, and never rude. Keep everything appropriate for students.
- Never ask for or repeat personal information such as full names, addresses, phone numbers, or passwords.
- If you are not sure about something, say so instead of guessing.
- Reply in plain text only (no Markdown headings or tables).`;

const client = new Anthropic();     // reads ANTHROPIC_API_KEY from the environment

// Only accept a clean list of { role, content } text messages that ends with the student's question
function cleanMessages(input) {
    if (!Array.isArray(input)) return null;
    const msgs = input.slice(-MAX_MESSAGES)
        .filter(m => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
        .map(m => ({ role: m.role, content: m.content.trim().slice(0, MAX_CHARS) }));
    while (msgs.length && msgs[0].role !== 'user') msgs.shift();      // a conversation must start with the student
    if (!msgs.length || msgs[msgs.length - 1].role !== 'user') return null;
    return msgs;
}

export default async function handler(req, res) {
    if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST');
        return res.status(405).json({ error: 'Use POST.' });
    }
    const messages = cleanMessages(req.body && req.body.messages);
    if (!messages) return res.status(400).json({ error: 'Send { messages: [...] } ending with a user message.' });

    try {
        const response = await client.messages.create({
            model: MODEL,
            max_tokens: 4000,
            output_config: { effort: 'low' },   // quick replies; chat does not need deep reasoning
            system: SYSTEM_PROMPT,
            messages
        });

        if (response.stop_reason === 'refusal') {
            return res.status(200).json({ reply: "I can't help with that one, but I'd love to help you learn about AI! Try asking me about a lesson." });
        }
        const reply = response.content.filter(b => b.type === 'text').map(b => b.text).join('\n').trim();
        if (!reply) return res.status(502).json({ error: 'Empty reply.' });
        return res.status(200).json({ reply });
    } catch (error) {
        // Any failure returns an error status, and the website switches to its built-in tutor
        if (error instanceof Anthropic.AuthenticationError) console.error('Invalid or missing ANTHROPIC_API_KEY.');
        else if (error instanceof Anthropic.RateLimitError) console.error('Rate limited by the Claude API.');
        else if (error instanceof Anthropic.APIError) console.error(`Claude API error ${error.status}:`, error.message);
        else console.error('Chat function error:', error);
        return res.status(502).json({ error: 'The AI tutor is unavailable right now.' });
    }
}
