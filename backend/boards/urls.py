from django.urls import path, re_path, include
from rest_framework_nested import routers
from rest_framework.routers import SimpleRouter
from .views import (
    BoardViewSet, BoardTemplateListView, SampleBoardListView, SampleBoardDetailView,
    SampleBoardBundleView,
    ColumnViewSet, SwimlaneViewSet, LabelViewSet, CardViewSet,
    CardQueryViewSet, CustomFieldDefinitionViewSet, CustomFieldSetViewSet,
    SwimlaneCustomFieldDefinitionViewSet, ComputedValueDefinitionViewSet,
    NotificationListView, NotificationMarkReadView, NotificationUnreadCountView,
    VersionView, JoinBoardView,
    NeedsReassignmentListView, NeedsReassignmentAssignView, BoardNeedsReassignmentView,
)

# Use SimpleRouter (not DefaultRouter) for the parent router to avoid a
# ValueError on startup. DefaultRouter calls format_suffix_patterns() when its
# .urls property is accessed, and NestedDefaultRouter does too — registering
# the same drf_format_suffix converter twice raises ValueError on any
# manage.py invocation.
router = SimpleRouter()
router.register(r"boards", BoardViewSet, basename="board")
# Top-level, cross-board card query endpoint (#1112) — list only, registered
# alongside `boards` rather than nested under it since it spans boards. Distinct
# from `boards_router`'s `boards/<board_pk>/cards/` (CardViewSet, basename
# "board-card") below.
router.register(r"cards", CardQueryViewSet, basename="card")

boards_router = routers.NestedDefaultRouter(router, r"boards", lookup="board")
boards_router.register(r"columns", ColumnViewSet, basename="board-column")
boards_router.register(r"swimlanes", SwimlaneViewSet, basename="board-swimlane")
boards_router.register(r"labels", LabelViewSet, basename="board-label")
boards_router.register(r"cards", CardViewSet, basename="board-card")
boards_router.register(
    r"custom-fields", CustomFieldDefinitionViewSet, basename="board-custom-field"
)
boards_router.register(
    r"field-sets", CustomFieldSetViewSet, basename="board-field-set"
)
boards_router.register(
    r"swimlane-custom-fields",
    SwimlaneCustomFieldDefinitionViewSet,
    basename="board-swimlane-custom-field",
)
boards_router.register(
    r"computed-values",
    ComputedValueDefinitionViewSet,
    basename="board-computed-value",
)

urlpatterns = [
    # The templates endpoint must come before include(router.urls) so Django
    # matches it before the router's boards/<pk>/ pattern can claim "templates"
    # as a board PK.
    path("boards/templates/", BoardTemplateListView.as_view()),
    # Same reason as templates/: before the router, so "samples" is not a board PK.
    path("boards/samples/", SampleBoardListView.as_view()),
    re_path(r"^boards/samples/(?P<sample_id>[a-z0-9_]+)/$", SampleBoardDetailView.as_view()),
    re_path(r"^boards/samples/(?P<sample_id>[a-z0-9_]+)/bundle/$", SampleBoardBundleView.as_view()),
    # Board invite join (#1444) — before the router for the same reason as
    # templates/ above.
    path("boards/join/<str:token>/", JoinBoardView.as_view(), name="board-join"),
    # In-board Needs reassignment cue (#3203, experimental): board admins only.
    path("boards/<int:board_pk>/needs-reassignment/", BoardNeedsReassignmentView.as_view()),
    path("", include(router.urls)),
    path("", include(boards_router.urls)),
    path("notifications/", NotificationListView.as_view()),
    path("notifications/mark-read/", NotificationMarkReadView.as_view()),
    path("notifications/unread-count/", NotificationUnreadCountView.as_view()),
    path("needs-reassignment/", NeedsReassignmentListView.as_view()),
    path("needs-reassignment/assign/", NeedsReassignmentAssignView.as_view()),
    path("version/", VersionView.as_view()),
]
