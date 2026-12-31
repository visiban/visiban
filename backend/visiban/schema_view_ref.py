"""Stop ``@extend_schema`` actions from keeping their last request alive (#3007).

Why this module exists
----------------------
drf-spectacular's ``@extend_schema`` on a viewset action stores a schema *class*
in the action's init kwargs (``f.kwargs["schema"] = ExtendedSchema``). On every
request Django's ``View.__init__`` does ``setattr(view, "schema", <that class>)``,
which runs DRF's ``ViewInspector.__set__``::

    self.instance_schemas[instance] = other   # a WeakKeyDictionary: fine
    if other is not None:
        other.view = instance                 # other is a CLASS here

Assigning ``view`` on the class replaces the inherited ``view`` property with a
plain class attribute, so each decorated action's schema class holds a strong
reference to the last view instance that served it, and through ``view.request``
and ``view.response`` to that request's whole response and every model instance
it loaded. Nothing frees it until the next request to the same action.

For ``GET /boards/{id}/full/`` that is about 107,000 objects on the nightly load
test fixture, alive for the life of the process. They cost memory, and they cost
time: every full (generation 2) collection on every later request walks them.
That made every later full collection slower and contributed to the tail the
nightly load test saw on ``card_search`` and the other light scenarios measured
after ``board_full``; it was only part of each pause (#3007, see
``docs/development/nightly-load-test-card-search-history.md``).

The fix
-------
Skip the class-level assignment. drf-spectacular never reads ``view`` from the
class: its generator instantiates the schema class itself and sets ``view`` on
that instance (``SchemaGenerator.create_view`` / ``_set_schema_to_view``). A
schema *instance* passed through init kwargs still gets ``view`` as before, and
``view.schema`` still resolves through ``instance_schemas`` exactly as before.
"""

from rest_framework.schemas.inspectors import ViewInspector

_ORIGINAL_SET = ViewInspector.__set__


def _set_without_class_reference(self, instance, other):
    self.instance_schemas[instance] = other
    # A class is shared by every request to the action; pinning the view on it
    # is the leak described above. An instance belongs to this view alone.
    if other is not None and not isinstance(other, type):
        other.view = instance


def install():
    """Patch ``ViewInspector.__set__`` in place. Idempotent."""
    ViewInspector.__set__ = _set_without_class_reference


def uninstall():
    """Restore DRF's original ``__set__`` (tests only)."""
    ViewInspector.__set__ = _ORIGINAL_SET
