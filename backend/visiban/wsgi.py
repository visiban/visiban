import os
from django.core.wsgi import get_wsgi_application

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "visiban.settings")
application = get_wsgi_application()

# Same collector policy as asgi.py (#3008); see visiban/gc_policy.py.
from visiban.gc_policy import freeze_startup_heap  # noqa: E402

freeze_startup_heap()
