-- Greeting in the first reply, in every language the agents use (English, Hindi, Urdu, Telugu, Tamil, Bengali; script or Latin letters).
UPDATE sop_rules SET definition_json = '{"phrases": ["hello", "hi", "namaste", "assalam", "dear player", "dear", "welcome", "welcome to", "swagat", "swagatam", "namaskar", "namaskaram", "vanakkam", "khush aamdeed", "salam", "నమస్కారం", "స్వాగతం", "नमस्ते", "नमस्कार", "स्वागत", "السلام علیکم", "السلام", "خوش آمدید", "வணக்கம்", "வரவேற்கிறோம்", "নমস্কার", "স্বাগতম"], "scope": "first"}', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE sop_defined = 1 AND status != 'retired' AND rule_type = 'required_phrase'
   AND sop_excerpt = 'Agents must greet the customer in their first reply.';
