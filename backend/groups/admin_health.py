"""Shared read-only health history inline for the Django admin (#3052, #3069)."""
from django.contrib import admin
from django.db.models import OuterRef, Subquery
from django.forms.models import _get_foreign_key

# Django admin inlines do not paginate and boards write health rows automatically,
# so the history inline shows only the newest rows (#3069 perf-check).
HEALTH_HISTORY_INLINE_CAP = 100


class HealthChangeInlineBase(admin.TabularInline):
    """Read-only health history, newest first.

    History rows carry attribution, so they are written only by
    ``groups.health_history`` and are never editable here; a parent save from
    the admin already records its own row through ``record_if_changed``.
    Subclasses set ``model`` to the per-entity ``HealthStatusChangeBase``
    subclass.
    """

    extra = 0
    can_delete = False
    fields = ("changed_at", "changed_by", "kind", "from_status", "to_status", "note", "reason")
    readonly_fields = fields
    ordering = ("-changed_at", "-id")
    verbose_name_plural = f"Health history (latest {HEALTH_HISTORY_INLINE_CAP})"

    def get_queryset(self, request):
        # select_related: the author column would otherwise cost a query per row.
        qs = super().get_queryset(request)
        # A sliced queryset cannot be filtered by the inline formset (parent FK), so cap by
        # id membership in a newest-N subquery correlated on the parent FK: per parent, not global.
        fk = _get_foreign_key(self.parent_model, self.model, fk_name=self.fk_name).name
        newest = (
            self.model._default_manager.filter(**{fk: OuterRef(fk)})
            .order_by("-changed_at", "-id")
            .values("pk")[:HEALTH_HISTORY_INLINE_CAP]
        )
        return qs.filter(pk__in=Subquery(newest)).select_related("changed_by").order_by("-changed_at", "-id")

    def has_add_permission(self, request, obj=None):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        return False
