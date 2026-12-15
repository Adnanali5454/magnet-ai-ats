# DigiLocker research note (plan 7.17)

Researched 20 Oct 2026 with one web search. **Nothing here was tested and no endpoint is written in code.** The connector `digilocker` is only a placeholder with availability "waiting".

## Verified (from the pages found)

- DigiLocker publishes **Terms of Use for Requesters** (June 2025 edition on API Setu). A requester organisation names a senior authorised representative to start and finish onboarding; NeGD verifies the details and can suspend access for misrepresentation. Access is limited to retrieving documents shared through DigiLocker, and the requester must get **explicit, informed user consent** before accessing documents.
  Source: https://cf-media.api-setu.in/resources/DigiLocker-Terms-of-User-Requester-june-2025.pdf
- Third party providers (for example Setu) describe the user flow: create a request, the user consents in DigiLocker, list the documents, fetch a consented document. They mention scope codes such as ADHAR (Aadhaar), PANCR (PAN), DRVLC (driving licence), and the split between "issued" documents (from the original source) and "uploaded" ones (added by the user).
  Source: https://docs.setu.co/data/digilocker/quickstart (a reseller, not the government specification)

## Not verified (do not build on these yet)

- The official requester API specification and its current version, base URLs, token endpoints, sandbox availability and timeline. One blog cites a "Requester Meri Pehchaan API Specification v2.4"; **not confirmed**.
- Whether the company qualifies as a requester, the fees, and the approval time.
- Whether using a reseller (Setu, Decentro and similar) is acceptable to the owner instead of direct onboarding. This is a commercial and DPDP decision.

## Next steps for the owner

1. Pick direct onboarding (partners / API Setu requester account) or a licensed reseller.
2. Name the senior authorised representative and complete the requester application.
3. Get the current specification and sandbox keys; save the spec link here.
4. Then the build is small: an OAuth connector like the existing ones (`OAuthSupport` in `connectors/types.ts`), a portal button "Fetch from DigiLocker" gated by `DIGILOCKER_ENABLED=on`, consent recorded under purpose `digilocker` (text already in `verification/consent.ts`), and fetched files stored as `candidate_documents` with `source = "digilocker"`. Fetched documents are still reviewed by a person.
