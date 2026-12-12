"""Shared read-only health history inline for the Django admin (#3052, #3069)."""
from django.contrib import admin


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
    verbose_name_plural = "Health history"

    def get_queryset(self, request):
        # select_related: the author column would otherwise cost a query per row.
        return super().get_queryset(request).select_related("changed_by").order_by("-changed_at", "-id")

    def has_add_permission(self, request, obj=None):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        return False
