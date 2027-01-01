{{/*
Backend environment variables — used by every container of the backend and
analytics pods: their init containers and app containers.

All of them read the RUNTIME Secret (visiban.secretName). Until #1117 there was
a second, hook-managed "bootstrap" copy of that Secret, because migrations ran in
a Helm pre-upgrade hook Job and Helm reconciles a plain Secret only after hooks
complete — so the Job would otherwise have read the previous revision's values.
Migrations now run as an init container in the pods, which Helm creates
long after it has applied the Secret, so the one runtime Secret is the only
source and there is nothing left to keep in sync.

Invocation: {{ include "visiban.backendEnv" . }}
*/}}
{{- define "visiban.backendEnv" -}}
{{- $ctx := . -}}
{{- $secret := include "visiban.secretName" . -}}
- name: DJANGO_SECRET_KEY
  valueFrom:
    secretKeyRef:
      name: {{ $secret }}
      key: django-secret-key
- name: DATABASE_URL
  valueFrom:
    secretKeyRef:
      name: {{ $secret }}
      key: database-url
{{- if include "visiban.databasePasswordFromSecret" $ctx }}
- name: DATABASE_URL_PASSWORD
  valueFrom:
    secretKeyRef:
      name: {{ include "visiban.postgresql.secretName" $ctx }}
      key: password
{{- end }}
- name: DEBUG
  value: {{ $ctx.Values.backend.settings.debug | quote }}
{{- /*
Operator-configured hosts ONLY (#1230). The frontend nginx is a catch-all
(`server_name _`) that forwards the client's Host header, so appending
localhost/127.0.0.1 here would let any client reaching the frontend Service
directly send `Host: localhost` and be accepted -- defeating the pin to the
public domain (Host-header poisoning of password-reset links, cache keys).
In-pod callers (probes, helm tests) send an explicit Host instead; see the
`visiban.probeHost` helper.
*/}}
- name: ALLOWED_HOSTS
  value: {{ $ctx.Values.backend.settings.allowedHosts | quote }}
- name: CORS_ALLOWED_ORIGINS
  value: {{ $ctx.Values.backend.settings.corsAllowedOrigins | quote }}
- name: FRONTEND_URL
  value: {{ $ctx.Values.backend.settings.frontendUrl | quote }}
- name: SITE_DOMAIN
  value: {{ $ctx.Values.backend.settings.siteDomain | quote }}
- name: APP_VERSION
  value: {{ $ctx.Chart.AppVersion | quote }}
- name: DJANGO_ADMIN_ALLOWED_IPS
  value: {{ $ctx.Values.backend.settings.adminAllowedIPs | quote }}
{{- if $ctx.Values.backend.settings.silencedSystemChecks }}
- name: SILENCED_SYSTEM_CHECKS
  value: {{ $ctx.Values.backend.settings.silencedSystemChecks | quote }}
{{- end }}
- name: USE_X_ACCEL_REDIRECT
  value: "false"
{{- /*
  Object storage (#1466). Non-secret settings only: the access key is added to
  the backend app container alone (backend-deployment.yaml). `default dict`:
  --reuse-values from an older release has no objectStorage key. Renders nothing
  without a bucket, so the default render is unchanged.
*/}}
{{- $objectStorage := $ctx.Values.backend.objectStorage | default dict }}
{{- if $objectStorage.enabled }}
- name: MEDIA_STORAGE
  value: "s3"
{{- end }}
{{- with $objectStorage.bucket }}
- name: MEDIA_S3_BUCKET
  value: {{ . | quote }}
- name: MEDIA_S3_REGION
  value: {{ $objectStorage.region | default "" | quote }}
- name: MEDIA_S3_ENDPOINT_URL
  value: {{ $objectStorage.endpointUrl | default "" | quote }}
{{- end }}
- name: REDIS_URL
  {{- /*
  The bundled Valkey's Service is named off $.Release.Name directly
  (release-valkey-primary) — NOT off visiban.fullname (release-visiban). The
  name is inherited from the bitnami/valkey subchart the chart used until
  #1200; templates/valkey.yaml keeps it on purpose so this URL, and so every
  existing install's REDIS_URL, is unchanged across `helm upgrade`. Using
  visiban.fullname here once pointed at a Service that never existed, so the
  backend could never reach Valkey: the readiness probe failed forever and
  `helm upgrade --wait` timed out (#1116 deploy-testing gap).
  */}}
  value: {{ if (include "visiban.valkeyEnabled" $ctx) }}{{ printf "redis://%s-valkey-primary:6379/0" $ctx.Release.Name | quote }}{{ else }}{{ $ctx.Values.externalRedis.url | quote }}{{ end }}
- name: REDIS_CACHE_URL
  value: {{ if (include "visiban.valkeyEnabled" $ctx) }}{{ printf "redis://%s-valkey-primary:6379/1" $ctx.Release.Name | quote }}{{ else }}{{ $ctx.Values.externalRedis.cacheUrl | quote }}{{ end }}
{{- /*
  Bundled Valkey password (#1211), only with valkey.auth.enabled. REDIS_URL and
  REDIS_CACHE_URL above stay the plain, password-free URLs; settings.py
  (_apply_redis_password) percent-encodes this value into both. That is what
  makes an existingSecret password with "/" or "@" in it work — see
  visiban.valkeyAuthEnabled in _helpers.tpl.
*/}}
{{- if include "visiban.valkeyAuthEnabled" $ctx }}
- name: REDIS_URL_PASSWORD
  {{- include "visiban.valkeyAuthValueFrom" $ctx | nindent 2 }}
{{- else if include "visiban.externalRedisAuthEnabled" $ctx }}
{{- /*
  External instance (#1361): same variable, same backend encoding, from the
  operator's Secret. Exclusive with the branch above by construction — that one
  needs valkey.enabled, this one needs it off. See
  visiban.externalRedisAuthEnabled in _helpers.tpl.
*/}}
- name: REDIS_URL_PASSWORD
  valueFrom:
    secretKeyRef:
      name: {{ $ctx.Values.externalRedis.existingSecret }}
      key: {{ include "visiban.externalRedisAuthSecretKey" $ctx }}
{{- end }}
{{- /*
  EMAIL_BACKEND is emitted ONLY when explicitly configured. Setting it pins the
  backend and suppresses the DB-backed configuration in Admin → Settings → Email
  (#306) — so emitting it unconditionally, as this chart did before 1.2, made
  that feature permanently inert on every Kubernetes install and left no way to
  install-then-configure. Leave backend.email.backend empty to keep the admin UI
  usable; set it to pin a specific backend on purpose.
*/}}
{{- if $ctx.Values.backend.email.backend }}
- name: EMAIL_BACKEND
  value: {{ printf "django.core.mail.backends.%s.EmailBackend" $ctx.Values.backend.email.backend | quote }}
{{- end }}
- name: EMAIL_HOST
  value: {{ $ctx.Values.backend.email.host | quote }}
- name: EMAIL_PORT
  value: {{ $ctx.Values.backend.email.port | quote }}
- name: EMAIL_HOST_USER
  value: {{ $ctx.Values.backend.email.user | quote }}
- name: EMAIL_USE_TLS
  value: {{ $ctx.Values.backend.email.useTls | quote }}
- name: EMAIL_USE_SSL
  value: {{ $ctx.Values.backend.email.useSsl | quote }}
- name: DEFAULT_FROM_EMAIL
  value: {{ $ctx.Values.backend.email.fromAddress | quote }}
{{- /*
  EMAIL_VERIFICATION is emitted ONLY when set, as EMAIL_BACKEND is above (#3647).
  Setting it fixes the mode and makes the site admin switch "Require email
  confirmation" read-only. Empty leaves the choice to that switch, which starts off.
*/}}
{{- if $ctx.Values.backend.settings.emailVerification }}
- name: EMAIL_VERIFICATION
  value: {{ $ctx.Values.backend.settings.emailVerification | quote }}
{{- end }}
- name: MAX_UPLOAD_SIZE_BYTES
  {{- /*
  int64 before quote is load-bearing: sprig's `quote` coerces through float64,
  so a bare `| quote` renders 10485760 as "1.048576e+07" — which Django's
  env.int() cannot parse, crash-looping the pod on a value that looks fine in
  values.yaml. Caught by scripts/helm-structure-check.sh section 6.
  */}}
  value: {{ $ctx.Values.backend.settings.maxUploadSizeBytes | int64 | quote }}
- name: IMPORT_MAX_SIZE_BYTES
  {{- /* Canonical name since #1873; the backend still reads the 1.2 pre-release VISIBAN_IMPORT_MAX_SIZE as a deprecated alias. */}}
  {{- /* int64 before quote for the same float64-coercion reason as above. */}}
  {{- /* default: `helm upgrade --reuse-values` from a pre-1.2 release has no importMaxSizeBytes key, which would otherwise render "0". */}}
  value: {{ $ctx.Values.backend.settings.importMaxSizeBytes | default 26214400 | int64 | quote }}
- name: IMPORT_ARCHIVE_MAX_BYTES
  {{- /* #2897. The backend clamps it to 256 MiB; default covers --reuse-values from a release without the key. */}}
  value: {{ $ctx.Values.backend.settings.importArchiveMaxBytes | default 268435456 | int64 | quote }}
- name: IMPORT_ARCHIVE_MAX_ENTRIES
  value: {{ $ctx.Values.backend.settings.importArchiveMaxEntries | default 5000 | int64 | quote }}
- name: IMPORT_USER_DAILY_BYTES
  {{- /* hasKey, not default: 0 (off) is a real value. */}}
  value: {{ (hasKey $ctx.Values.backend.settings "importUserDailyBytes" | ternary $ctx.Values.backend.settings.importUserDailyBytes 1073741824) | int64 | quote }}
- name: ATTACHMENT_MAX_PER_CARD
  {{- /* #2007. int64 before quote as above. hasKey, not `default`: 0 (no limit) is a real value, and `default` would replace it; the fallback covers `--reuse-values` from a release without the key. */}}
  value: {{ (hasKey $ctx.Values.backend.settings "attachmentMaxPerCard" | ternary $ctx.Values.backend.settings.attachmentMaxPerCard 100) | int64 | quote }}
- name: ATTACHMENT_MAX_BYTES_PER_CARD
  value: {{ (hasKey $ctx.Values.backend.settings "attachmentMaxBytesPerCard" | ternary $ctx.Values.backend.settings.attachmentMaxBytesPerCard 1073741824) | int64 | quote }}
- name: ATTACHMENT_MAX_BYTES_PER_BOARD
  {{- /* #2418. hasKey, not `default`, as above; the fallback 0 (no limit) covers `--reuse-values` from a release without the key. */}}
  value: {{ (hasKey $ctx.Values.backend.settings "attachmentMaxBytesPerBoard" | ternary $ctx.Values.backend.settings.attachmentMaxBytesPerBoard 0) | int64 | quote }}
- name: ATTACHMENT_MAX_BYTES_PER_INSTANCE
  value: {{ (hasKey $ctx.Values.backend.settings "attachmentMaxBytesPerInstance" | ternary $ctx.Values.backend.settings.attachmentMaxBytesPerInstance 0) | int64 | quote }}
- name: COMMENT_MAX_PER_CARD
  {{- /* #2376. hasKey, not `default`, as for the attachment quotas: 0 (no limit) is a real value. */}}
  value: {{ (hasKey $ctx.Values.backend.settings "commentMaxPerCard" | ternary $ctx.Values.backend.settings.commentMaxPerCard 1000) | int64 | quote }}
- name: CHECKLIST_MAX_ITEMS_PER_CARD
  value: {{ (hasKey $ctx.Values.backend.settings "checklistMaxItemsPerCard" | ternary $ctx.Values.backend.settings.checklistMaxItemsPerCard 500) | int64 | quote }}
- name: ANALYTICS_MAX_CONCURRENT
  {{- /* #2428. int64 before quote as above; the fallback covers `--reuse-values` from a release without the key. The schema keeps both at least 1. */}}
  value: {{ (hasKey $ctx.Values.backend.settings "analyticsMaxConcurrent" | ternary $ctx.Values.backend.settings.analyticsMaxConcurrent 1) | int64 | quote }}
{{- if hasKey $ctx.Values.backend.settings "mallocArenaMax" }}
- name: MALLOC_ARENA_MAX
  {{- /* #2879. hasKey, not `with`: 0 (glibc's default) is a real value. Without the key (`--reuse-values`) nothing renders and the image's own value of 2 applies. */}}
  value: {{ $ctx.Values.backend.settings.mallocArenaMax | int64 | quote }}
{{- end }}
{{- with $ctx.Values.backend.settings.logFormat }}
{{- /* Absent under --reuse-values from an older release: the backend default, text (#1467). */}}
- name: LOG_FORMAT
  value: {{ . | quote }}
{{- end }}
{{- if hasKey $ctx.Values.backend.settings "gcFreezeAfterStartup" }}
- name: GC_FREEZE_AFTER_STARTUP
  {{- /* #3008. hasKey, not `with`: false is a real value. Without the key (`--reuse-values`) nothing renders and the backend's own default (on) applies. */}}
  value: {{ $ctx.Values.backend.settings.gcFreezeAfterStartup | ternary "true" "false" | quote }}
{{- end }}
- name: ANALYTICS_MAX_MOVEMENTS
  value: {{ (hasKey $ctx.Values.backend.settings "analyticsMaxMovements" | ternary $ctx.Values.backend.settings.analyticsMaxMovements 150000) | int64 | quote }}
- name: ANALYTICS_MAX_SECONDS
  value: {{ (hasKey $ctx.Values.backend.settings "analyticsMaxSeconds" | ternary $ctx.Values.backend.settings.analyticsMaxSeconds 45) | int64 | quote }}
{{- with $ctx.Values.backend.settings.attachmentUploadRate }}
- name: ATTACHMENT_THROTTLE_UPLOAD_RATE
  value: {{ . | quote }}
{{- end }}
{{- with $ctx.Values.backend.settings.cardLinkWriteRate }}
- name: CARD_LINK_THROTTLE_WRITE_RATE
  value: {{ . | quote }}
{{- end }}
{{- /* "smtp", or empty backend with a host (1.1 values files) -- see visiban.emailSmtpPassword (#2016). */}}
{{- if include "visiban.emailSmtpPassword" $ctx }}
- name: EMAIL_HOST_PASSWORD
  valueFrom:
    secretKeyRef:
      name: {{ include "visiban.emailSecretName" $ctx }}
      key: {{ $ctx.Values.backend.email.passwordKey | default "email-password" }}
{{- end }}
- name: GOOGLE_CLIENT_ID
  valueFrom:
    secretKeyRef:
      name: {{ $secret }}
      key: google-client-id
- name: GOOGLE_CLIENT_SECRET
  valueFrom:
    secretKeyRef:
      name: {{ $secret }}
      key: google-client-secret
- name: GITHUB_CLIENT_ID
  valueFrom:
    secretKeyRef:
      name: {{ $secret }}
      key: github-client-id
- name: GITHUB_CLIENT_SECRET
  valueFrom:
    secretKeyRef:
      name: {{ $secret }}
      key: github-client-secret
- name: GITLAB_CLIENT_ID
  valueFrom:
    secretKeyRef:
      name: {{ $secret }}
      key: gitlab-client-id
- name: GITLAB_CLIENT_SECRET
  valueFrom:
    secretKeyRef:
      name: {{ $secret }}
      key: gitlab-client-secret
{{- if $ctx.Values.backend.oauth.oidc.serverUrl }}
- name: OIDC_SERVER_URL
  value: {{ $ctx.Values.backend.oauth.oidc.serverUrl | quote }}
- name: OIDC_CLIENT_ID
  valueFrom:
    secretKeyRef:
      name: {{ $secret }}
      key: oidc-client-id
- name: OIDC_CLIENT_SECRET
  valueFrom:
    secretKeyRef:
      name: {{ $secret }}
      key: oidc-client-secret
- name: OIDC_PROVIDER_NAME
  value: {{ $ctx.Values.backend.oauth.oidc.providerName | quote }}
{{- end }}
{{- if $ctx.Values.backend.settings.forceInsecureCookies }}
- name: FORCE_INSECURE_COOKIES
  value: "true"
{{- end }}
{{- with $ctx.Values.backend.settings.csrfCookieDomain }}
- name: CSRF_COOKIE_DOMAIN
  value: {{ . | quote }}
{{- end }}
{{- /* SECURE_HSTS_SECONDS (#3347). null, or no key (`--reuse-values`), renders
  nothing, so the backend default applies. kindIs, not `with`: 0 (no header) is a
  real value. int64 before quote, or 31536000 renders as 3.1536e+07. */}}
{{- if not (kindIs "invalid" $ctx.Values.backend.settings.secureHstsSeconds) }}
- name: SECURE_HSTS_SECONDS
  value: {{ $ctx.Values.backend.settings.secureHstsSeconds | int64 | quote }}
{{- end }}
{{- /* Optional feature flags (#1835). Rendered only when true: the backend
  defaults both to off, so the default render stays byte-identical. */}}
{{- if $ctx.Values.backend.settings.mcpServerEnabled }}
- name: MCP_SERVER_ENABLED
  value: "true"
{{- end }}
{{- /* PAT_REFUSE_LEGACY_TOKENS (#1571). null (and a 1.2 values file with no key)
  renders nothing, so the backend default applies; true or false is passed
  through, so an operator can still opt out once the default flips. */}}
{{- if not (kindIs "invalid" $ctx.Values.backend.settings.patRefuseLegacyTokens) }}
- name: PAT_REFUSE_LEGACY_TOKENS
  value: {{ $ctx.Values.backend.settings.patRefuseLegacyTokens | quote }}
{{- end }}
{{- /* Opt-in PostgreSQL connection pool (#1958). Rendered only when enabled: the
  backend defaults it off, so the default render stays byte-identical. */}}
{{- /* default dict: `helm upgrade --reuse-values` from 1.2 has no dbPool key, and reading .enabled off nil is a render failure. */}}
{{- $dbPool := $ctx.Values.backend.settings.dbPool | default dict }}
{{- if $dbPool.enabled }}
- name: DATABASE_POOL
  value: "true"
- name: DATABASE_POOL_MIN_SIZE
  value: {{ $dbPool.minSize | default 2 | int64 | quote }}
- name: DATABASE_POOL_MAX_SIZE
  value: {{ $dbPool.maxSize | default 10 | int64 | quote }}
{{- end }}
{{- /* Cache socket timeouts (#1465). Rendered only when set: the backend
  defaults both to 0.5 seconds, so the default render stays byte-identical. */}}
{{- /* default dict: `helm upgrade --reuse-values` from 1.2 has no cacheTimeouts key. */}}
{{- $cacheTimeouts := $ctx.Values.backend.settings.cacheTimeouts | default dict }}
{{- if $cacheTimeouts.connectSeconds }}
- name: REDIS_CACHE_SOCKET_CONNECT_TIMEOUT
  value: {{ $cacheTimeouts.connectSeconds | toString | quote }}
{{- end }}
{{- if $cacheTimeouts.socketSeconds }}
- name: REDIS_CACHE_SOCKET_TIMEOUT
  value: {{ $cacheTimeouts.socketSeconds | toString | quote }}
{{- end }}
{{- if $ctx.Values.backend.settings.gitLensEnabled }}
- name: GIT_LENS_ENABLED
  value: "true"
{{- end }}
{{- /* GIT_LENS_MAX_PAGES (#1580). Rendered only when set; null (the default) and
  a key missing under --reuse-values render nothing, so the backend's own
  default of 3 applies. The schema bounds it to 1..10. */}}
{{- if not (kindIs "invalid" $ctx.Values.backend.settings.gitLensMaxPages) }}
- name: GIT_LENS_MAX_PAGES
  value: {{ $ctx.Values.backend.settings.gitLensMaxPages | int | toString | quote }}
{{- end }}
{{- /* GIT_LENS_GITLAB_INSTANCE_FETCH_BUDGET (#3147). Rendered only when set; null
  (the default) and a key missing under --reuse-values render nothing, so the
  backend's own default of 0 (off) applies. The schema bounds it to >= 0. */}}
{{- if not (kindIs "invalid" $ctx.Values.backend.settings.gitLensGitlabInstanceFetchBudget) }}
- name: GIT_LENS_GITLAB_INSTANCE_FETCH_BUDGET
  value: {{ $ctx.Values.backend.settings.gitLensGitlabInstanceFetchBudget | int | toString | quote }}
{{- end }}
{{- /* GIT_LENS_GITLAB_URL / GIT_LENS_GITLAB_TOKEN (#1645). The URL renders only
  when set. The token renders only with the lens on and a token to read: from
  the chart Secret when secret.gitLensGitlabToken is set, or from an
  existingSecret's optional git-lens-gitlab-token key (optional: true, so a
  Secret without the key keeps the lens anonymous instead of failing the pod). */}}
{{- if $ctx.Values.backend.settings.gitLensGitlabUrl }}
- name: GIT_LENS_GITLAB_URL
  value: {{ $ctx.Values.backend.settings.gitLensGitlabUrl | quote }}
{{- end }}
{{- if and $ctx.Values.backend.settings.gitLensEnabled (or $ctx.Values.secret.gitLensGitlabToken $ctx.Values.secret.existingSecret) }}
- name: GIT_LENS_GITLAB_TOKEN
  valueFrom:
    secretKeyRef:
      name: {{ $secret }}
      key: git-lens-gitlab-token
      optional: true
{{- end }}
{{- /* Outbound webhooks (#863). Rendered only when set, like the flags above. */}}
{{- if $ctx.Values.backend.settings.webhooksEnabled }}
- name: WEBHOOKS_ENABLED
  value: "true"
{{- end }}
{{- /* INSTANCE_TIMEZONE (#2312). Rendered only when set; the app defaults to UTC. */}}
{{- if $ctx.Values.backend.settings.instanceTimezone }}
- name: INSTANCE_TIMEZONE
  value: {{ $ctx.Values.backend.settings.instanceTimezone | quote }}
{{- end }}
{{- if $ctx.Values.backend.settings.webhookAllowedPrivateTargets }}
- name: WEBHOOK_ALLOWED_PRIVATE_TARGETS
  value: {{ $ctx.Values.backend.settings.webhookAllowedPrivateTargets | quote }}
{{- end }}
{{- /* WEBHOOK_EGRESS_PROXY (#2056). Rendered only when set; unset delivers directly. */}}
{{- if $ctx.Values.backend.settings.webhookEgressProxy }}
- name: WEBHOOK_EGRESS_PROXY
  value: {{ $ctx.Values.backend.settings.webhookEgressProxy | quote }}
{{- end }}
{{- if $ctx.Values.backend.settings.smtpAllowPrivateHosts }}
- name: SMTP_ALLOW_PRIVATE_HOSTS
  value: "true"
{{- end }}
{{- /*
  Per-destination-host webhook limits (#2055). Rendered whenever set, 0
  included (0 turns a limit off); a key missing under --reuse-values renders
  nothing and the backend keeps its own default, which matches values.yaml.
*/}}
{{- if not (kindIs "invalid" $ctx.Values.backend.settings.webhookHostMaxPerMinute) }}
- name: WEBHOOK_HOST_MAX_PER_MINUTE
  value: {{ $ctx.Values.backend.settings.webhookHostMaxPerMinute | int | toString | quote }}
{{- end }}
{{- if not (kindIs "invalid" $ctx.Values.backend.settings.webhookHostMaxConcurrency) }}
- name: WEBHOOK_HOST_MAX_CONCURRENCY
  value: {{ $ctx.Values.backend.settings.webhookHostMaxConcurrency | int | toString | quote }}
{{- end }}
{{- /*
  NUM_PROXIES (#1180, #1951). An explicit operator value always wins. When it
  is unset, the chart's Ingress is enabled and the frontend Service is
  ClusterIP (so traffic only reaches it through the ingress), the hop count is two: this
  chart's frontend nginx appends one X-Forwarded-For entry and the ingress
  controller in front of it appends another, so 2 is what lets per-IP limits
  see the real client address. With ingress disabled and nothing set, nothing
  is rendered and the backend keeps its own default of 1. `kindIs "invalid"`
  is how a template sees YAML null (and a key missing under --reuse-values).
*/}}
{{- if not (kindIs "invalid" $ctx.Values.backend.settings.numProxies) }}
- name: NUM_PROXIES
  value: {{ $ctx.Values.backend.settings.numProxies | int | toString | quote }}
{{- else if and (($ctx.Values.ingress | default dict).enabled) (eq (($ctx.Values.frontend.service | default dict).type | default "ClusterIP") "ClusterIP") }}
- name: NUM_PROXIES
  value: "2"
{{- end }}
{{- /*
Public share-board cache window (#2380, #1965). Unset (null) renders nothing, so
the backend keeps its own default of 15 seconds and the default render is
unchanged. 0 or a negative value is a real setting that turns the cache off, so
test for a missing key with kindIs "invalid", never truthiness.
*/}}
{{- if not (kindIs "invalid" $ctx.Values.backend.settings.shareBoardCacheTtlSeconds) }}
- name: SHARE_BOARD_CACHE_TTL_SECONDS
  value: {{ $ctx.Values.backend.settings.shareBoardCacheTtlSeconds | int | toString | quote }}
{{- end }}
{{- /*
Dimension matrix snapshot window (#2745). Same contract as the share cache above:
unset (null) renders nothing (backend default 120), 0 or negative is a real
setting that turns the cache off, so test with kindIs "invalid".
*/}}
{{- if not (kindIs "invalid" $ctx.Values.backend.settings.dimensionMatrixCacheTtlSeconds) }}
- name: DIMENSION_MATRIX_CACHE_TTL_SECONDS
  value: {{ $ctx.Values.backend.settings.dimensionMatrixCacheTtlSeconds | int | toString | quote }}
{{- end }}
{{- /*
Extra outbound-TLS roots (#3001). Only with the mount (visiban.outboundCA.volume
and .volumeMount, in every pod that includes this block): settings.py refuses
to start when the named file is missing.
*/}}
{{- if include "visiban.outboundCA.enabled" $ctx }}
- name: OUTBOUND_TLS_EXTRA_CA_FILE
  value: {{ include "visiban.outboundCA.path" $ctx | quote }}
{{- end }}
{{- include "visiban.demoEnv" $ctx }}
{{- end }}

{{/*
Public demo mode env (#1180). Renders NOTHING unless demo.enabled, so the
default render is byte-identical to a chart without demo mode.

Included by visiban.backendEnv, so every container that imports Django settings
gets it: the backend's and analytics' init and app containers, the
scheduled-job pods, and the demo seed and reset pods. That is
deliberate — DEMO_MODE is what arms the write fence, and a pod that serves or
seeds the demo without it is the #3932 shape in TruePPM (a chart that rendered
demo mode and set the variable nowhere).

DEMO_RESET_SCHEDULE is rendered from the SAME value the reset CronJob's
`schedule` uses, and rendered EMPTY when the reset is disabled, so the login
page and the countdown bar can never state a cadence that is not running
(TruePPM ADR-1197 D9). The backend reads empty as "no reset scheduled".

The visitor password reaches the pod through the demo Secret, never as a
literal: it is published on the login page by design, but a values file is
copied and adapted far more often than it is read.
*/}}
{{- define "visiban.demoEnv" -}}
{{- if include "visiban.demoEnabled" . }}
- name: DEMO_MODE
  value: "true"
- name: DEMO_LOGIN_USERNAME
  value: {{ include "visiban.demoLoginUsername" . | quote }}
- name: DEMO_LOGIN_PASSWORD
  valueFrom:
    secretKeyRef:
      name: {{ include "visiban.demoSecretName" . }}
      key: demo-login-password
- name: DEMO_RESET_SCHEDULE
  value: {{ include "visiban.demoResetSchedule" . | quote }}
{{- with .Values.demo.throttle.userRate }}
- name: DEMO_THROTTLE_USER_RATE
  value: {{ . | quote }}
{{- end }}
{{- end }}
{{- end }}
