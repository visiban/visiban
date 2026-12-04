"""One guard for every DRF ``PrimaryKeyRelatedField``: infinity is a 400 (#2872).

JSON parses ``1e999`` to float infinity. DRF looks the value up with
``queryset.get(pk=data)`` and catches only ``TypeError``/``ValueError``, so the
``OverflowError`` from ``int(inf)`` reached the client as a 500.

Installed on the DRF class itself, from ``BoardsConfig.ready()``, for the same
reason as ``visiban.json_fields``: declared fields, the ones ``ModelSerializer``
generates, ``many=True`` children, subclasses and enterprise serializers all
inherit it. Only the exception is translated, so no value that DRF accepted
before is accepted or refused differently.
"""
from rest_framework import relations

_INSTALLED_FLAG = "_visiban_overflow_guard"


def install():
    """Wrap ``PrimaryKeyRelatedField.to_internal_value`` once; safe to call again."""
    original = relations.PrimaryKeyRelatedField.to_internal_value
    if getattr(original, _INSTALLED_FLAG, False):
        return

    def to_internal_value(self, data):
        try:
            return original(self, data)
        except OverflowError:
            self.fail("incorrect_type", data_type=type(data).__name__)

    setattr(to_internal_value, _INSTALLED_FLAG, True)
    relations.PrimaryKeyRelatedField.to_internal_value = to_internal_value
