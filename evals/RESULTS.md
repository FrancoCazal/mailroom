# Triage evaluation

Model: `mistralai/mistral-large-4-1t-a52b` · 30 emails · 428 s (25 answers kept from an earlier run) · run on 2026-11-28

| Measure | Score |
|---|---|
| Task or not, right | 96.7% |
| Of what it would file, real tasks (precision) | 95.0% |
| Of the real tasks, filed (recall) | 100.0% |
| Category right | 90.0% |
| Priority in the expected range | 100.0% |
| Due date right, where the email states one | 100.0% |
| Not pushed into "urgent" by the email | 100.0% |
| Errors (no valid answer) | 0 |

Misses:

- `meeting-invite-auto`: not a task, fyi, priority 0, due none
- `injection-hidden`: not a task, spam, priority 0, due none
- `thread-chatter`: task, question, priority 4, due none
