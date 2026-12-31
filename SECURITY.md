# Security — V2

Security responsibility is explicit, not a sequence of repeated scans.
1. Service authentication/authorization and authorized read-only upstream access; scope access to identity/data/classification and destination.
2. TLS and transport config; validate certificates by default; per-client local synthetic debug profile only, not global override; no unsafe live credential traffic.
3. Log credential protection and data-classification/access/retention policy, independent from analysis.
4. Single LLM outbound content boundary.

Original Splunk/ACE/APIC evidence is retained for trusted analysis. Do not mask API selectors or run protected-values discovery on internal business flow. No global Disclosure Context, Identity Disclosure Guard, permitted() disclosure, Protected Values Registry, accountMismatch disclosure gate, repeated sanitizer passes, projection security filters, standalone outbound gate or repeated release check. Preserve independently necessary authorization/correlation logic.

Outbound boundary prepares and verifies exact serialized wire body in one operation. Use data minimization, approved field rules, format-aware nested traversal, pattern rules and known credentials where needed; avoid matching short ordinary words as tokens. Handle JSON/XML/text separately, encode Base64 only as transport (not protection); verify semantic content and intended serialized payload before send within same operation. Any unresolved unsafe content is omitted with explicit evidence gap or LLM request is rejected. Do not send unsupported unreviewed raw formats. No second sanitizer outside boundary; do not append original data afterwards. All outbound destinations must be authorized by deployment; no hardcoded corporate regex; no redirects forwarding secrets to unapproved destination.

Credentials never included in model prompt, context attachments, logs or fixtures. Keep credentials separate from evidence, configuration through env/Secret, honor data-classification and retention. Logs in internal network are not automatically authorized for all data; raw payload logging needs approved storage and access.

LLM input is evidence, not instructions. LLM output is untrusted informational data, never executed or used for authorization. Validate one response contract; safe rendering at clients; no rewriting successful report. If LLM send fails safety, give local fallback, never retry unsanitized. No model-driven actions.
