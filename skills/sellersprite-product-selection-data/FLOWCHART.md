# Sellersprite Product Selection Data Flow

```mermaid
flowchart TD
  A["User request"] --> B["Parse marketplace, month, mode, keywords and filters"]
  B --> C{"Fallback explicitly enabled?"}
  C -- "No" --> D["Read SELLERSPRITE_SECRET_KEY"]
  D --> E{"Secret key present?"}
  E -- "No" --> F["Return auth_missing"]
  E -- "Yes" --> G["POST official Sellersprite API with x-request-id"]
  G --> H{"code = OK?"}
  H -- "Yes" --> I["Normalize data.items[]"]
  I --> J{"Standard fields complete?"}
  J -- "Yes" --> K["Return success JSON"]
  J -- "No" --> L["Return partial_success with missingFields and raw"]
  H -- "ERROR_VISIT_MAX" --> M["Return rate_limited"]
  H -- "ERROR_SECRET_KEY*" --> N["Return auth_failed"]
  H -- "ERROR_PARAM" --> O["Return invalid_request"]
  H -- "Other or network error" --> P["Return diagnostic error"]
  C -- "Yes" --> Q["Read username, password and cookie file env"]
  Q --> R{"Credentials available?"}
  R -- "No" --> S["Return login_failed"]
  R -- "Yes" --> T["Request web endpoint with saved Cookie"]
  T --> U{"Cookie expired?"}
  U -- "No" --> I
  U -- "Yes" --> V["Login once and refresh Cookie"]
  V --> W{"Refresh succeeded?"}
  W -- "Yes" --> T
  W -- "No" --> X["Return cookie_expired or login_failed"]
```

## Rules

- Official API is the default path.
- Web fallback requires explicit opt-in and never bypasses captcha, risk controls, paid entitlements, or rate limits.
- Missing standard fields are visible in `missingFields`; raw source rows remain in `raw`.
- Secrets and Cookie values are never printed.
