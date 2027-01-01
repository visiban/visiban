{{/*
Render-time validation. Fires during `helm template`, `helm install`, and
`helm upgrade` — before any resource is applied — so configuration errors
surface immediately instead of as a crash-looping migrate init container 90
seconds later.

Each block uses Helm's `fail` to stop rendering with a friendly, actionable
message (copy-pasteable command + the exact `--set` flag). Soft warnings live
in NOTES.txt where they don't block render.

Skipped entirely when secret.existingSecret is set, since the chart doesn't
manage the Secret in that case and cannot inspect its contents.
*/}}
{{- define "visiban.validate" -}}
{{- $key := .Values.secret.djangoSecretKey -}}
{{- if not .Values.secret.existingSecret }}
{{- if or (eq $key "") (eq $key "change-me-in-production") }}
{{- fail "\n\nVisiban: secret.djangoSecretKey is empty or set to the chart's placeholder.\n\nGenerate a secure key with:\n    python3 -c 'import secrets; print(secrets.token_hex(50))'\n\n…then pass it via:\n    --set-string secret.djangoSecretKey=<key>\nor in your values.secret.yaml file.\n" -}}
{{- end }}
{{- end }}

{{- /*
    Only fails when the operator has actually configured an SMTP host via the
    chart. An empty host now means "I will configure email in Admin → Settings →
    Email after install" (#306), which is a supported flow and must not be
    blocked at render time — the old check keyed on backend.email.backend, which
    defaulted to "smtp", so it refused every install that intended to use the
    admin UI, and the escape hatch it suggested pinned EMAIL_BACKEND and
    disabled that UI too.

    A placeholder sender is still rejected: mail from example.com fails
    SPF/DMARC and silently breaks account recovery.
*/ -}}
{{- $from := .Values.backend.email.fromAddress -}}
{{- if .Values.backend.email.host }}
{{- if or (eq $from "") (contains "example.com" $from) }}
{{- fail "\n\nVisiban: backend.email.host is set but backend.email.fromAddress is empty or still points at example.com.\nVisiban refuses to send mail from a placeholder sender — it fails SPF/DMARC and silently breaks password resets.\n\nSet a real sender:\n    --set backend.email.fromAddress=noreply@yourdomain.com\n\nOr leave backend.email.host empty and configure email after install in Admin -> Settings -> Email.\n" -}}
{{- end }}
{{- end }}
{{- /* values.schema.json cannot compare two values, so the HPA bounds are checked here (#1466). */}}
{{- $hpa := .Values.backendAutoscaling | default dict }}
{{- if $hpa.enabled }}
{{- $min := int ($hpa.minReplicas | default 2) }}
{{- $max := int ($hpa.maxReplicas | default 5) }}
{{- if gt $min $max }}
{{- fail (printf "\n\nVisiban: backendAutoscaling.minReplicas (%d) is greater than backendAutoscaling.maxReplicas (%d).\nKubernetes rejects such a HorizontalPodAutoscaler at apply time. Set both, for example:\n    --set backendAutoscaling.minReplicas=2 --set backendAutoscaling.maxReplicas=5\n" $min $max) -}}
{{- end }}
{{- end }}

{{- /*
    Metrics without a token (#1467). The backend refuses to start without one, so
    this would otherwise be a crash loop. secret.existingSecret alone is not a
    token source: the chart cannot see whether that Secret has the key. The
    message never repeats the token.
*/ -}}
{{- if include "visiban.metricsEnabled" . }}
{{- if not .Values.metrics.existingSecret }}
{{- if .Values.secret.existingSecret }}
{{- fail "\n\nVisiban: metrics.enabled is true and secret.existingSecret is set, so the chart manages no Secret to keep metrics.token in.\n\nPut the token in a Secret and name it:\n    --set metrics.existingSecret=<your-secret> --set metrics.existingSecretKey=metrics-token\nIt may be the same Secret as secret.existingSecret.\n" -}}
{{- end }}
{{- if not (regexMatch "^[!-~]{32,}$" (.Values.metrics.token | default "" | toString)) }}
{{- fail "\n\nVisiban: metrics.enabled is true but metrics.token is missing, shorter than 32 characters, or contains spaces.\n\nGenerate one with:\n    python3 -c \"import secrets; print(secrets.token_urlsafe(32))\"\nand set metrics.token in your values.secret.yaml file, or name a Secret you manage with metrics.existingSecret.\n" -}}
{{- end }}
{{- end }}
{{- end }}

{{- if and .Values.backend.email.useTls .Values.backend.email.useSsl }}
{{- fail "\n\nVisiban: backend.email.useTls and backend.email.useSsl cannot both be true.\nUse STARTTLS on port 587 (useTls), or implicit SSL on port 465 (useSsl).\n" -}}
{{- end }}

{{- /* An empty list renders ALLOWED_HOSTS="" (the chart no longer appends localhost, #1230): Django rejects every request and no pod ever becomes ready. */ -}}
{{- if eq (trim (toString .Values.backend.settings.allowedHosts)) "" }}
{{- fail "\n\nVisiban: backend.settings.allowedHosts is empty.\nDjango would reject every request (including the pod's own probes) and no pod would become ready.\n\nSet your real hostname(s) (comma-separated):\n    --set backend.settings.allowedHosts=boards.yourdomain.com\n" -}}
{{- end }}

{{- if contains "visiban.example.com" .Values.backend.settings.allowedHosts }}
{{- fail "\n\nVisiban: backend.settings.allowedHosts still contains the placeholder visiban.example.com.\nDjango will reject any request whose Host header is not in this list.\n\nSet your real hostname(s) (comma-separated):\n    --set backend.settings.allowedHosts=boards.yourdomain.com\n" -}}
{{- end }}

{{- /*
    Catch-all and loopback entries (#1360). The frontend nginx is a catch-all
    (`server_name _`) that forwards the client's Host header, so "*" accepts
    any Host and a loopback name accepts `Host: localhost` from any client that
    reaches the frontend Service directly (NodePort, LoadBalancer, host-less
    Ingress rule). Either one re-opens the Host-header poisoning (password-reset
    links, cache keys) that #1230 closed by no longer appending localhost.

    Matched per entry, exactly, after trim + lowercase (Django lowercases its
    patterns too), so "localhost.example.com" or "mylocalhost" never trip it.
    The list and its normalization (leading dots, IPv6 spellings) live in
    visiban.unsafeAllowedHosts in _helpers.tpl. Other 127/8 addresses are
    deliberately not listed: the point is the names a copy-pasted dev config
    carries, not every address.

    A hard fail, not a NOTES.txt warning: NOTES is never shown by GitOps
    renderers (Argo CD, Flux) or `helm template | kubectl apply`, so a warning
    would let a pinned install carry these entries silently. The explicit
    opt-out covers the one legitimate need (`kubectl port-forward` and a
    browser on http://localhost); NOTES.txt then names the entries on every
    install/upgrade so the opt-in stays visible.
*/ -}}
{{- $unsafeHosts := include "visiban.unsafeAllowedHosts" . -}}
{{- if and $unsafeHosts (not .Values.backend.settings.allowUnsafeHosts) }}
{{- fail (printf "\n\nVisiban: backend.settings.allowedHosts contains %s.\nThe frontend nginx forwards whatever Host header a client sends, so a catch-all (*) or loopback entry lets any client that reaches the Service directly be accepted under that Host -- the password-reset link and cache-key poisoning #1230 closed.\n\nList only your real hostname(s) (comma-separated):\n    --set backend.settings.allowedHosts=boards.yourdomain.com\n\nFor `kubectl port-forward`, send the real Host instead of adding localhost:\n    curl -H \"Host: boards.yourdomain.com\" http://localhost:8080/\n\nIf you knowingly need the entry (only the backend's in-cluster callers can reach it, or a strict Ingress rejects other hosts), opt in explicitly:\n    --set backend.settings.allowUnsafeHosts=true\nSee \"Helm: catch-all and loopback allowedHosts entries fail the render\" in docs/administration/upgrade/1.2-deployment.md.\n" $unsafeHosts) -}}
{{- end }}

{{- /*
  Removed bitnami/postgresql subchart (#1911). Chart 0.8.0 dropped the
  dependency rather than fixing it, for three reasons:
    - It never rendered with this chart's own values: postgresql.image is the
      bundled StatefulSet's image STRING (schema-enforced since 1.2), and Helm
      hands the whole postgresql block to the subchart, whose templates need an
      image MAP under the same key. Keeping both would mean renaming a key
      every default install reads, to save a mode no install could deploy.
    - Its default images are Bitnami's, and Bitnami no longer publishes
      versioned tags to Docker Hub -- the reason the chart moved PostgreSQL
      (and, in #1200, Valkey) to its own StatefulSet on official images.
    - The render-time guards (the password check below) and CI only ever
      exercised the StatefulSet, so the mode was documented but untested.

  true FAILS rather than being ignored. A release can really be running the
  subchart: charts 1.0 and 1.1 (and earlier) rendered it when the values file
  replaced postgresql.image with a Bitnami image map (the 1.2 schema rejects
  that map) or set it to null. Ignoring the flag on such a release would not move its data:
  the chart's StatefulSet has the subchart's name, <release>-postgresql, with
  a different selector, which Kubernetes refuses to change in place, so
  `helm upgrade` would fail partway -- after re-pointing the
  <release>-postgresql Service at pods that do not exist, cutting the running
  backend off from its database. Failing the render stops the upgrade before
  anything is applied; the upgrade note has the dump-and-restore path. An
  explicit false still renders.
*/ -}}
{{- if .Values.postgresql.subchartEnabled }}
{{- fail "\n\nVisiban: postgresql.subchartEnabled is true, but the bitnami/postgresql subchart was removed in chart 0.8.0 (#1911).\nIt did not render with this chart's values (postgresql.image is the bundled StatefulSet's image string, not the subchart's image map), and Bitnami no longer publishes versioned tags for its default images.\n\nUse the bundled PostgreSQL StatefulSet on the official postgres image (the default):\n    --set postgresql.subchartEnabled=false\nor an external database:\n    --set postgresql.enabled=false --set postgresql.subchartEnabled=false --set externalDatabase.host=<host>\n\nIf a release is running the subchart today, migrate its data first (pg_dump, then restore into the new database). Nothing has been applied yet.\nSee \"Helm: the Bitnami PostgreSQL subchart is removed\" in docs/administration/upgrade/1.3-deployment.md.\n" -}}
{{- end }}

{{- /*
  Empty postgresql.image (#1911). `postgresql.image: null` -- how a values file
  let the removed subchart fall back to its own image map -- deletes the key,
  so the schema's string type never sees it and the StatefulSet would render
  `image:` with nothing after it, which only the API server rejects, at apply
  time. An operator following the subchart migration would hit that after
  deleting the old claim, so it fails here, before anything is applied.
*/ -}}
{{- if and .Values.postgresql.enabled (eq (toString (.Values.postgresql.image | default "")) "") }}
{{- fail "\n\nVisiban: postgresql.image is empty or null. The bundled PostgreSQL StatefulSet needs one repository:tag string.\nRemove the key from your values file to use the default (postgres:17), or set it explicitly:\n    --set postgresql.image=postgres:17\nA values file written for the removed bitnami/postgresql subchart may set it to null or to an image map; neither applies to this chart (#1911).\n" -}}
{{- end }}

{{- /*
  Bundled PostgreSQL password (#1864), for the bundled StatefulSet
  (templates/postgresql.yaml). Until #1911 it also keyed on subchartEnabled;
  that mode now fails the render above. A literal default in a published
  values.yaml is not a secret, and an empty value is no better, so the render
  refuses both.

  With postgresql.auth.existingSecret the bundled PostgreSQL AND the backend
  both read the password from that Secret (the backend via DATABASE_URL_PASSWORD,
  #1910), so postgresql.auth.password is unused and the check is skipped. With
  secret.existingSecret as well, the operator's own database-url is used and
  the check is likewise skipped (as before #1910).
*/ -}}
{{- $pgPw := toString .Values.postgresql.auth.password -}}
{{- if and .Values.postgresql.enabled (not .Values.postgresql.auth.existingSecret) }}
{{- if or (eq $pgPw "visiban") (eq $pgPw "") }}
{{- fail "\n\nVisiban: postgresql.auth.password is empty or set to the chart's placeholder \"visiban\".\nThe placeholder is the literal default in values.yaml, so it is not a secret.\n\nGenerate a strong password and pass it via:\n    --set-string postgresql.auth.password=<password>\nor in your values.secret.yaml file.\n\npostgresql.auth.existingSecret clears this check: with it set, both PostgreSQL and the backend take the password from that Secret (key \"password\").\n\nExisting installs: set the password BEFORE upgrading. See \"Helm: the placeholder PostgreSQL password fails the render\" in docs/administration/upgrade/1.2-deployment.md.\n" -}}
{{- end }}
{{- end }}
{{- include "visiban.legacyRedisGuards" . }}
{{- include "visiban.valkeyGuards" . }}
{{- include "visiban.externalRedisGuards" . }}
{{- include "visiban.demoGuards" . }}
{{- include "visiban.outboundCAGuards" . }}
{{- include "visiban.objectStorageGuards" . }}
{{- /* Opt-in DB connection pool (#1958). psycopg_pool refuses min_size > max_size at startup; fail at render instead of crash-looping every pod. default dict: --reuse-values from 1.2 has no dbPool key. */ -}}
{{- $dbPool := .Values.backend.settings.dbPool | default dict }}
{{- if $dbPool.enabled }}
{{- if gt (int64 ($dbPool.minSize | default 2)) (int64 ($dbPool.maxSize | default 10)) }}
{{- fail "\n\nVisiban: backend.settings.dbPool.minSize is larger than maxSize (defaults 2 and 10).\nThe pool cannot keep more connections open than it may open.\n\nSet minSize <= maxSize.\n" -}}
{{- end }}
{{- end }}
{{- end }}

{{/*
Deprecated 1.1 `redis:` values block (#2002). Chart 1.1 configured a bitnami/redis
subchart under `redis:`; 1.2 renamed it `valkey:`. Two cases:
  - `redis.enabled` alone is honored as a deprecated alias (visiban.valkeyEnabled),
    so the common external-Redis upgrade (`redis.enabled: false` +
    externalRedis.url) keeps working. Deprecated in 1.2, removed no earlier than 1.3.
  - Any other `redis.*` key (auth, image, master, commonConfiguration,
    architecture, ...) configured the old subchart and nothing reads it now.
    Ignoring it would silently drop a password or a pinned image, so it fails
    the render and says how each key maps (or that it must be dropped): a blind
    rename is wrong, e.g. a Redis image tag is not a Valkey tag.
  - redis.enabled=true with an explicit valkey.enabled=false is a contradiction
    (valkey.enabled defaults to true, so only an explicit setting yields it).
*/}}
{{- define "visiban.legacyRedisGuards" -}}
{{- $r := .Values.redis | default dict -}}
{{- $extra := list -}}
{{- range $k := keys $r | sortAlpha -}}
{{- if ne $k "enabled" -}}{{- $extra = append $extra $k -}}{{- end -}}
{{- end -}}
{{- if $extra -}}
{{- fail (printf "\n\nVisiban: the top-level `redis:` values block was renamed to `valkey:` in Visiban 1.2 and these `redis` keys are no longer read: %s.\nIgnoring them would silently drop settings such as a password or image pin, so the render refuses.\n\nDo NOT just rename `redis:` to `valkey:`; the keys differ:\n  - redis.enabled: valkey.enabled (for an external instance: valkey.enabled=false with externalRedis.url and externalRedis.cacheUrl).\n  - redis.image.*: DROP. A Redis tag such as 7.4.3 is not a Valkey tag (valkey/valkey:7.4.3 does not exist); the default is valkey/valkey:8-alpine.\n  - redis.master.persistence.*: valkey.primary.persistence.* (valkey.master.* is accepted but ignored).\n  - redis.auth.*: valkey.auth.*; to keep an existing Secret also set valkey.auth.existingSecretPasswordKey to redis-password (the Bitnami key; the default here is valkey-password).\n  - redis.architecture, redis.commonConfiguration: drop unless you customized them.\n\nUpgrade with your edited values file:\n    helm upgrade <release> <chart> -f <your-values>.yaml\n`helm upgrade --reuse-values` from a 1.1 release does not work with this chart version: the previous release's values lack keys that the 1.2 templates read.\nSee \"Helm: values key redis renamed to valkey\" in docs/administration/upgrade/1.2-deployment.md.\n" (join ", " $extra)) -}}
{{- end -}}
{{- if and (hasKey $r "enabled") (not (kindIs "invalid" $r.enabled)) $r.enabled (not .Values.valkey.enabled) -}}
{{- fail "\n\nVisiban: redis.enabled is true but valkey.enabled is false. The deprecated `redis.enabled` alias and `valkey.enabled` disagree.\nUse only valkey.enabled (true for the bundled Valkey, false with externalRedis.url and externalRedis.cacheUrl) and remove redis.enabled from your values file, then upgrade with it: helm upgrade <release> <chart> -f <your-values>.yaml (not --reuse-values).\nSee \"Helm: values key redis renamed to valkey\" in docs/administration/upgrade/1.2-deployment.md.\n" -}}
{{- end -}}
{{- end -}}

{{/*
Bundled Valkey guards (#1200). Until chart 0.5.0 the `valkey` block configured
the bitnami/valkey subchart; templates/valkey.yaml now reads it. A leftover
subchart value that would CHANGE what runs, if the chart silently ignored it,
fails the render here instead — a values file that asked for replicas or a
Bitnami image must not quietly get something else. A password is supported
since #1211, and refused only when it has no source.
*/}}
{{- define "visiban.valkeyGuards" -}}
{{- if include "visiban.valkeyEnabled" . -}}
{{- $v := .Values.valkey -}}
{{- if ne (toString ($v.architecture | default "standalone")) "standalone" -}}
{{- fail (printf "\n\nVisiban: valkey.architecture is %q, but the bundled Valkey is standalone only (chart 0.5.0+, #1200).\nThe backend only ever connected to the primary, so the old subchart's replicas were never used.\n\nRemove the override:\n    --set valkey.architecture=standalone\nor point externalRedis at a replicated instance with --set valkey.enabled=false.\n" (toString $v.architecture)) -}}
{{- end -}}
{{- /*
  Password auth (#1211). Until #1211 auth.enabled=true was refused outright:
  REDIS_URL carried no password, so it never produced a working deploy. It now
  works, with the password from EXACTLY ONE of auth.password (a chart-managed
  Secret) or auth.existingSecret (+ existingSecretPasswordKey). Neither is
  refused rather than auto-generated: a generated password would need `lookup`
  to survive `helm upgrade`, and `lookup` returns nothing under `helm template`
  and GitOps renderers, which would silently rotate it on every sync.
*/ -}}
{{- if (dig "auth" "enabled" false $v) -}}
{{- $a := $v.auth -}}
{{- $pw := toString ($a.password | default "") -}}
{{- $es := toString ($a.existingSecret | default "") -}}
{{- if and (eq $pw "") (eq $es "") -}}
{{- fail "\n\nVisiban: valkey.auth.enabled is true but no password source is set.\nThe bundled Valkey needs exactly one of:\n    --set-string valkey.auth.password=\"$(openssl rand -hex 32)\"\nor a Secret you manage (key defaults to valkey-password):\n    kubectl create secret generic visiban-valkey --from-literal=valkey-password=\"$(openssl rand -hex 32)\"\n    --set valkey.auth.existingSecret=visiban-valkey\n" -}}
{{- end -}}
{{- if and (ne $pw "") (ne $es "") -}}
{{- fail "\n\nVisiban: valkey.auth.password and valkey.auth.existingSecret are both set.\nThe bundled Valkey takes its password from exactly one of them; clear the other:\n    --set valkey.auth.password=null\nor\n    --set valkey.auth.existingSecret=null\n" -}}
{{- end -}}
{{- if and (ne $es "") (not (regexMatch "^[a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?$" $es)) -}}
{{- fail (printf "\n\nVisiban: valkey.auth.existingSecret %q is not a valid Kubernetes Secret name (lowercase letters, digits, '-' and '.').\n" $es) -}}
{{- end -}}
{{- if not (regexMatch "^[-._a-zA-Z0-9]{1,253}$" (include "visiban.valkeyAuthSecretKey" $)) -}}
{{- fail (printf "\n\nVisiban: valkey.auth.existingSecretPasswordKey %q is not a valid Secret key (letters, digits, '-', '_' and '.').\n" (include "visiban.valkeyAuthSecretKey" $)) -}}
{{- end -}}
{{- end -}}
{{- /*
  `helm upgrade --reuse-values` from a subchart-era release carries the
  subchart's image defaults: registry registry-1.docker.io, repository
  bitnami/valkey, tag latest. The registry is Docker Hub, where the official
  image also lives, so a Docker Hub registry is treated as unset — otherwise the
  fix this guard prints (repository + tag) would not clear it, and the operator
  would get the same message back. Any OTHER registry is refused: the template
  never reads the key, and a mirror has to be named in `repository`.
*/ -}}
{{- $img := $v.image | default dict -}}
{{- $repo := toString ($img.repository | default "") -}}
{{- $tag := toString ($img.tag | default "") -}}
{{- $registry := toString ($img.registry | default "") -}}
{{- $fix := "\n\nUse the official image:\n    --set valkey.image.repository=valkey/valkey --set valkey.image.tag=8-alpine\n\nIf this is `helm upgrade --reuse-values` from a chart before 0.5.0, the old Bitnami values come from the previous release: pass the two flags above, or upgrade with --reset-then-reuse-values (Helm 3.14+) to take this chart's defaults. See \"Helm: bundled Valkey is no longer the Bitnami subchart\" in docs/administration/upgrade/1.2-deployment.md.\n" -}}
{{- if contains "bitnami" $repo -}}
{{- fail (printf "\n\nVisiban: valkey.image.repository is %q, a Bitnami image. The bundled Valkey now runs the official image with its own config (chart 0.5.0+, #1200); a Bitnami image does not start under it.%s" $repo $fix) -}}
{{- end -}}
{{- if not (has $registry (list "" "docker.io" "registry-1.docker.io" "index.docker.io")) -}}
{{- fail (printf "\n\nVisiban: valkey.image.registry is %q. The bundled Valkey (chart 0.5.0+, #1200) does not read that key, so the image would silently come from Docker Hub instead.\n\nPut a mirror in the repository and drop the registry:\n    --set valkey.image.registry=null --set valkey.image.repository=%s/valkey/valkey --set valkey.image.tag=8-alpine\n" $registry $registry) -}}
{{- end -}}
{{- if or (eq $repo "") (eq $tag "") (eq $tag "latest") -}}
{{- fail (printf "\n\nVisiban: valkey.image must name a repository and a pinned tag (got %q:%q). An empty or \"latest\" tag drifts across Valkey majors on every pod reschedule (#1200).%s" $repo $tag $fix) -}}
{{- end -}}
{{- end -}}
{{- end }}

{{/*
External Valkey/Redis password guards (#1361). Each fires only when
externalRedis.existingSecret is set, a key that did not exist before #1361, so
no existing install can trip one. A URL that carries its own password with no
existingSecret is never refused: that is how pre-#1361 installs connect.

  - existingSecret with the bundled Valkey on: the key would be silently
    ignored (the bundled Valkey takes its password from valkey.auth.*), so an
    operator who believes the backend authenticates with it would be wrong.
  - existingSecret AND a password in url/cacheUrl: two sources for one
    connection. settings.py refuses this at startup too, but here it fails
    before anything is applied, instead of as a crash-looping init container.
    Detected as ":" in the userinfo, the same rule as _apply_redis_password, so
    an ACL username alone (redis://visiban@host) is allowed. The message never
    echoes the URL: it carries the password.
*/}}
{{- define "visiban.externalRedisGuards" -}}
{{- $er := .Values.externalRedis | default dict -}}
{{- $es := toString (dig "existingSecret" "" $er) -}}
{{- if ne $es "" -}}
{{- if include "visiban.valkeyEnabled" . -}}
{{- fail "\n\nVisiban: externalRedis.existingSecret is set, but valkey.enabled is true, so the backend uses the bundled Valkey and would ignore it.\nFor the bundled Valkey's password use valkey.auth.existingSecret instead; to use an external instance:\n    --set valkey.enabled=false\n" -}}
{{- end -}}
{{- if not (regexMatch "^[a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?$" $es) -}}
{{- fail (printf "\n\nVisiban: externalRedis.existingSecret %q is not a valid Kubernetes Secret name (lowercase letters, digits, '-' and '.').\n" $es) -}}
{{- end -}}
{{- if not (regexMatch "^[-._a-zA-Z0-9]{1,253}$" (include "visiban.externalRedisAuthSecretKey" .)) -}}
{{- fail (printf "\n\nVisiban: externalRedis.existingSecretPasswordKey %q is not a valid Secret key (letters, digits, '-', '_' and '.').\n" (include "visiban.externalRedisAuthSecretKey" .)) -}}
{{- end -}}
{{- range $k := list "url" "cacheUrl" -}}
{{- $u := toString (dig $k "" $er) -}}
{{- $rest := regexReplaceAll "^[A-Za-z][-+.A-Za-z0-9]*://" $u "" -}}
{{- $authority := regexReplaceAll "[/?#].*$" $rest "" -}}
{{- if contains "@" $authority -}}
{{- $userinfo := regexReplaceAll "@[^@]*$" $authority "" -}}
{{- if contains ":" $userinfo -}}
{{- fail (printf "\n\nVisiban: externalRedis.existingSecret is set, but externalRedis.%s also carries a password. Set the password in one place only: remove it from the URL (a username may stay, e.g. redis://user@host:6379/0).\n" $k) -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- end }}

{{/*
Render-time guards for public demo mode (#1180), ported from TruePPM's
trueppm.demoGuards (_helpers.tpl, ADR-1197 D5/D6/D7). Nothing is emitted on the
happy path — every branch either fails the render or produces no output. Each
guard has a failing-render case in scripts/helm-structure-check.sh section 10.

"Fail the render, never sanitize at use": a value that could close a quote is
refused here rather than escaped wherever it is used.
*/}}
{{- define "visiban.demoGuards" -}}
{{- $demo := .Values.demo | default dict -}}
{{- $user := include "visiban.demoLoginUsername" . -}}
{{- $pass := include "visiban.demoLoginPassword" . -}}
{{- /*
  The dangerous direction first: a login hint with the fence OFF publishes a
  WORKING credential to a WRITABLE instance. A missing hint only breaks a demo;
  this one hands the internet an account.
*/ -}}
{{- if and (or $user $pass) (not (include "visiban.demoEnabled" .)) -}}
{{- fail "\n\nVisiban: demo.loginHint is set but demo.enabled is false.\nDEMO_MODE would not be rendered, so the write fence (DemoModeMiddleware) is OFF — this would publish a working login to a WRITABLE instance.\n\nEither turn the demo on (start from values-demo.yaml):\n    --set demo.enabled=true\nor clear demo.loginHint.\n" -}}
{{- end -}}
{{- if include "visiban.demoEnabled" . -}}
{{- if .Values.backend.settings.webhooksEnabled -}}
{{- fail "\n\nVisiban: backend.settings.webhooksEnabled cannot be true while demo.enabled is true.\nA public demo publishes a login, and webhooks send requests to addresses that login chooses (the backend refuses the combination too: system check webhooks.E001).\n\n    --set backend.settings.webhooksEnabled=false\n" -}}
{{- end -}}
{{- if not (and $user $pass) -}}
{{- fail "\n\nVisiban: demo.enabled is true but demo.loginHint.username and demo.loginHint.password are not both set.\nThe public demo IS a published login: without one the login page has nothing to offer, the seed creates no visitor, and `helm test` fails.\n\nSet both to the credential you intend to publish, e.g.:\n    --set demo.loginHint.username=visitor\n    --set demo.loginHint.password=\"$(openssl rand -base64 18 | tr -d '=+/')\"\n" -}}
{{- end -}}
{{- if not (regexMatch "^[A-Za-z0-9._@+-]{1,150}$" $user) -}}
{{- fail "\n\nVisiban: demo.loginHint.username may contain only letters, digits and . _ @ + - (max 150 characters). It is published on the login page and sent in the `helm test` request body.\n" -}}
{{- end -}}
{{- if has (lower $user) (list "admin" "maya" "jordan") -}}
{{- fail "\n\nVisiban: demo.loginHint.username must not be admin, maya or jordan — the demo seed uses those names for the site admin and the two member accounts, and would refuse to run. Use a dedicated name such as \"visitor\".\n" -}}
{{- end -}}
{{- if not (regexMatch "^[A-Za-z0-9._@+~!*=:,;?-]{8,128}$" $pass) -}}
{{- fail "\n\nVisiban: demo.loginHint.password must be 8-128 characters of letters, digits and . _ @ + ~ ! * = : , ; ? - (no quotes, spaces, backslashes or $).\nIt is published, so secrecy is not the point, but it must be unique to this demo and inert in shell and JSON. Generate one with:\n    openssl rand -base64 18 | tr -d '=+/'\n" -}}
{{- end -}}
{{- $admin := $demo.adminPassword | default "" | toString -}}
{{- $member := $demo.memberPassword | default "" | toString -}}
{{- if not $admin -}}
{{- fail "\n\nVisiban: demo.adminPassword is required when demo.enabled is true.\nIt is the demo site admin's password: never published, and the seed refuses to create an admin without one.\n    --set-string demo.adminPassword=\"$(openssl rand -base64 24)\"\n" -}}
{{- end -}}
{{- if not $member -}}
{{- fail "\n\nVisiban: demo.memberPassword is required when demo.enabled is true.\nIt is the password of the two seeded member accounts (not published); the seed refuses to run without it.\n    --set-string demo.memberPassword=\"$(openssl rand -base64 24)\"\n" -}}
{{- end -}}
{{- if or (eq $admin $pass) (eq $member $pass) -}}
{{- fail "\n\nVisiban: demo.adminPassword and demo.memberPassword must differ from demo.loginHint.password.\nThe login hint is PUBLISHED; reusing it would publish the admin or member credential too. The published password must open exactly one unprivileged account.\n" -}}
{{- end -}}
{{- $oauth := .Values.backend.oauth -}}
{{- if or $oauth.google.clientId $oauth.github.clientId $oauth.gitlab.clientId $oauth.oidc.serverUrl -}}
{{- fail "\n\nVisiban: demo.enabled is true but an SSO/OAuth provider is configured (backend.oauth.*).\nA public demo signs in only with the published password. A social login would let visitors create accounts the seed did not make and would need egress the demo NetworkPolicy denies.\n\nClear backend.oauth.google/github/gitlab.clientId and backend.oauth.oidc.serverUrl.\n" -}}
{{- end -}}
{{- if or (eq (toString .Values.backend.email.backend) "smtp") .Values.backend.email.host -}}
{{- fail "\n\nVisiban: demo.enabled is true but real SMTP is configured (backend.email.backend=smtp or backend.email.host set).\nA public demo must not be able to send mail to arbitrary addresses, and the demo NetworkPolicy denies the egress anyway.\n\nUse:\n    --set backend.email.backend=console --set backend.email.host=\"\"\n" -}}
{{- end -}}
{{- if .Values.backend.settings.allowUnsafeHosts -}}
{{- fail "\n\nVisiban: demo.enabled is true and backend.settings.allowUnsafeHosts is true.\nA public demo is the instance most exposed to Host-header poisoning, and it has no port-forward use to excuse a catch-all or loopback ALLOWED_HOSTS entry (#1360):\n    --set backend.settings.allowUnsafeHosts=false\n" -}}
{{- end -}}
{{- if .Values.backend.mediaPersistence.enabled -}}
{{- fail "\n\nVisiban: demo.enabled is true and backend.mediaPersistence.enabled is true.\nPublic demo mode gives visitors no upload path (the fence refuses uploads and the seed turns uploads off); a writable media PVC is defense in depth against a hole in that, so it is refused:\n    --set backend.mediaPersistence.enabled=false\n" -}}
{{- end -}}
{{- /*
  django-environ's env.bool() (environ.py's parse_value) casts by trying
  int(value) != 0 FIRST, and only falls back to a string membership check
  (BOOLEAN_TRUE_STRINGS, case-insensitive, trimmed) if that raises. So "2",
  "01" and "-1" are true via the int path (a re-check by completeness-check
  found the first version of this guard, which only checked string
  membership, missed exactly these) -- as well as every non-"true" string in
  BOOLEAN_TRUE_STRINGS. A guard that only caught "true" would let any of
  these through to a public demo with Django's debug pages served, the
  /admin/ IP allowlist off, and throttles raised to 9999/hour (#1180).
*/ -}}
{{- $debugRaw := trim (toString .Values.backend.settings.debug) -}}
{{- $debugTruthy := false -}}
{{- if regexMatch "^-?[0-9]+$" $debugRaw -}}
{{- $debugTruthy = ne (atoi $debugRaw) 0 -}}
{{- else if has (lower $debugRaw) (list "true" "on" "ok" "y" "yes") -}}
{{- $debugTruthy = true -}}
{{- end -}}
{{- if $debugTruthy -}}
{{- fail "\n\nVisiban: demo.enabled is true and backend.settings.debug is a truthy value.\nA public instance must never serve Django's debug pages.\n    --set backend.settings.debug=false\n" -}}
{{- end -}}
{{- if not .Values.networkPolicy.enabled -}}
{{- fail "\n\nVisiban: demo.enabled is true but networkPolicy.enabled is false.\nPublic demo mode renders an EGRESS policy that limits the backend, analytics, seed and reset pods to DNS and the release's own datastores (TruePPM ADR-1197 D7); it lives in the NetworkPolicy template.\n    --set networkPolicy.enabled=true\n" -}}
{{- end -}}
{{- if or (not .Values.postgresql.enabled) (not (include "visiban.valkeyEnabled" .)) -}}
{{- fail "\n\nVisiban: demo.enabled is true but postgresql.enabled and/or valkey.enabled is false.\nThe demo egress policy allows only DNS and the release's OWN bundled PostgreSQL and Valkey pods; it has no rule for an external database, so rendering it would cut the backend off from its datastore. Use the bundled datastores for a demo.\n" -}}
{{- end -}}
{{- if kindIs "invalid" .Values.backend.settings.numProxies -}}
{{- fail "\n\nVisiban: demo.enabled is true but backend.settings.numProxies is not set.\nLeaving it unset renders the backend default of 1 (2 when the chart's Ingress is enabled and the frontend Service is ClusterIP), which may not match your proxy chain, so per-client rate limits would not see the real client address (#1180).\n\nSet it to the number of trusted proxies between the internet and this chart's frontend Service (values-demo.yaml sets 2 for a Cloudflare Tunnel; use 1 if the frontend Service is exposed directly, with nothing in front of it):\n    --set backend.settings.numProxies=2\n" -}}
{{- else if lt (int .Values.backend.settings.numProxies) 1 -}}
{{- fail "\n\nVisiban: demo.enabled is true but backend.settings.numProxies is less than 1.\nThis chart's own frontend nginx always sits in front of the backend, so 0 means every visitor resolves to the frontend pod's address — one shared per-client rate-limit key for everyone (completeness-check, #1180).\n\nSet it to at least 1 (2 behind a Cloudflare Tunnel, per values-demo.yaml):\n    --set backend.settings.numProxies=2\n" -}}
{{- end -}}
{{- if include "visiban.demoResetEnabled" . -}}
{{- if not (regexMatch "^(@(hourly|daily|midnight)|[0-9*/,-]+ [0-9*/,-]+ \\* \\* \\*)$" (include "visiban.demoResetSchedule" .)) -}}
{{- fail "\n\nVisiban: demo.reset.schedule must be a minute/hour cron expression such as \"0 * * * *\" (day-of-month, month and day-of-week must be *), or @hourly/@daily/@midnight.\nThe backend derives the countdown visitors see from the same string and refuses to start on anything else.\n" -}}
{{- end -}}
{{- end -}}
{{- with ($demo.throttle | default dict).userRate -}}
{{- if not (regexMatch "^[1-9][0-9]*/(s|sec|second|m|min|minute|h|hour|d|day)$" (toString .)) -}}
{{- fail "\n\nVisiban: demo.throttle.userRate must look like <n>/<second|minute|hour|day>, e.g. \"60000/hour\".\n" -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- end }}

{{- /*
backend.outboundTls.extraCA (#3001): one source, and a usable key. Two sources
would be ambiguous about which roots the pods trust; an empty key would mount
nothing and crash-loop every backend-image pod at settings import.
*/ -}}
{{- define "visiban.outboundCAGuards" -}}
{{- $ca := dig "outboundTls" "extraCA" dict (.Values.backend | default dict) -}}
{{- $cm := dig "existingConfigMap" "" $ca -}}
{{- $sec := dig "existingSecret" "" $ca -}}
{{- if and $cm $sec -}}
{{- fail "\n\nVisiban: backend.outboundTls.extraCA sets both existingConfigMap and existingSecret. Name one source for the outbound CA bundle.\n" -}}
{{- end -}}
{{- if and (or $cm $sec) (not (regexMatch "^[-._a-zA-Z0-9]{1,253}$" (toString (dig "key" "" $ca)))) -}}
{{- fail "\n\nVisiban: backend.outboundTls.extraCA.key is empty or not a valid ConfigMap/Secret key (letters, digits, '-', '_' and '.'). Set it to the key that holds the PEM bundle (default ca-bundle.pem).\n" -}}
{{- end -}}
{{- end }}

{{/*
Object storage (#1466). The backend refuses these at startup; fail at render
instead of crash-looping every pod. default dict: --reuse-values from an older
release has no objectStorage key. A demo install resets its database on a
schedule and never empties a bucket, so the two are refused together.
*/}}
{{- define "visiban.objectStorageGuards" -}}
{{- $os := .Values.backend.objectStorage | default dict -}}
{{- /* Any "@": a password with an unencoded "/" would slip past a host-part match. Never echo the value. */ -}}
{{- if contains "@" (toString ($os.endpointUrl | default "")) -}}
{{- fail "\n\nVisiban: backend.objectStorage.endpointUrl must not contain a user name or password (or any '@').\nGive the keys in the Secret named by backend.objectStorage.existingSecret.\n" -}}
{{- end -}}
{{- if and $os.enabled (not $os.bucket) -}}
{{- fail "\n\nVisiban: backend.objectStorage.enabled is true but backend.objectStorage.bucket is empty.\n\nSet the bucket name:\n    --set backend.objectStorage.bucket=<bucket>\n" -}}
{{- end -}}
{{- if and $os.bucket (not $os.region) (not $os.endpointUrl) -}}
{{- fail "\n\nVisiban: backend.objectStorage.bucket is set with neither a region nor an endpoint URL.\n\nFor AWS:\n    --set backend.objectStorage.region=us-east-1\nFor another S3-compatible store:\n    --set backend.objectStorage.endpointUrl=https://s3.example.internal:9000\n" -}}
{{- end -}}
{{- if and $os.enabled (include "visiban.demoEnabled" .) -}}
{{- fail "\n\nVisiban: backend.objectStorage.enabled cannot be used with demo.enabled.\nA demo reset rebuilds the database and would leave every visitor's files in the bucket.\n\n    --set backend.objectStorage.enabled=false\n" -}}
{{- end -}}
{{- end -}}
