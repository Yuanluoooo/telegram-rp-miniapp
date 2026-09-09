# Chatbox request audit — 2026-09-09

Upstream: https://github.com/chatboxai/chatbox/tree/e97c1dbd4ad02d6e017b6ac4176e103f3175cb64

The previous app combined the global prompt and character card into a system
message, adding its own hierarchy prose. It then placed a predefined assistant
opening before the first user turn; upstream sequencing quoted that opening into
the user message. The resulting input was not the Chatbox transcript the owner
provided, even though both clients used DeepSeek V4 Flash.

New sessions now send the global prompt as system and the unchanged character
card as user. The model generates the opening; both card and opening are stored
and replayed. Only upstream Chatbox metadata is appended. Existing sessions are
preserved with a compatibility prefix; testing the new opening requires a new
session. No model call is made merely by opening a character page. The explicit
start button uses the same 1,000-credit charge/refund flow as each model reply.

## Authorized live checks

Four requests used the existing local DeepSeek credential, the built-in Lin Lan
card, a fixed opening and a neutral question about checking report data. These
checks called DeepSeek directly and did not debit app user balances. API keys and
reasoning text were not recorded. The first pair compared the former adapter to
the upstream transcript; the second compared the corrected adapter with that
same reference, holding timestamps constant within each pair.

| Request | Roles | First text | Text chunks | Total tokens |
| --- | --- | ---: | ---: | ---: |
| Previous app | system, user | 4.165 s | 170 | 2,348 |
| Chatbox reference | system, user, assistant, user | 2.878 s | 211 | 2,241 |
| Corrected app | system, user, assistant, user | 1.396 s | 94 | 1,995 |
| Chatbox reference (same input) | system, user, assistant, user | 1.108 s | 95 | 1,997 |

Total reported usage: 8,581 tokens, including cached input and reasoning tokens.
The corrected pair's complete serialized request bodies had the same SHA-256:
`7d02ad659c70d3a258f963f28f0cfd672ec78f0203eeb3638b95f62a8e7cf231`.
They each reported 1,840 input tokens. Both returned ordinary office dialogue,
but different wording. Four calls cannot establish a quality ranking or isolate
every cause of subjective differences. Timing is not a benchmark: cache hits,
network latency and generation lengths differed.

Scope: this verifies the pinned repository's no-tools text-chat path, not an
uninspected installed Chatbox version, optional memory, agent mode or tools.
Workers use UTC for metadata; the user's desktop timezone may differ. Real
conversations and start timestamps will also differ unless explicitly matched.

Re-run offline checks with `node --test tests/*.test.mjs`. Set CHATBOX_SOURCE_DIR
to the pinned upstream checkout for the differential source checks. The opt-in
`node scripts/debug-chatbox.mjs --live` makes two paid current/reference requests;
use it only after API-spending authorization. It prints hashes and ordinary test
answers, never authorization headers.
