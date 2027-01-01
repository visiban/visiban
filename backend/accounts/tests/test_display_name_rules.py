"""A display name holds one line of text, and account mail greets with none of it."""

from pathlib import Path

from allauth.account.models import EmailAddress
from allauth.socialaccount.models import SocialAccount
from django.core import mail
from django.core.cache import cache
from django.template.loader import get_template
from django.test import TestCase
from rest_framework.test import APIClient

from accounts.models import User
from accounts.serializers import SocialSignupSerializer

PASSWORD = "pass12345678"  # gitleaks:allow -- test-only fixture password
TYPED = "Typed Name example.test/link"
MULTILINE = "First line\nSecond line"
REFUSED = [MULTILINE, "a\rb", "a\tb", "a\x00b", "a\x7fb", "a\x85b", "a\u2028b", "a\u2029b"]
ACCEPTED = ["Zoë O'Brien-Smith", "田中 太郎", "\U0001F469\u200D\U0001F4BB Dev", ""]
NAME_URLS = ["/api/v1/auth/me/", "/api/v1/auth/user/"]


class ResetMailGreetingTests(TestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)

    def test_provider_notice_greets_with_nothing_the_person_chose(self):
        user = User.objects.create_user(
            username="typed.username", email="person@one.example", password=None, display_name=TYPED
        )
        EmailAddress.objects.create(user=user, email=user.email, verified=False, primary=True)
        SocialAccount.objects.create(user=user, provider="github", uid="uid-7319.58")

        response = APIClient().post("/api/v1/auth/password/reset/", {"email": user.email})

        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(mail.outbox), 1)
        body = mail.outbox[0].body
        self.assertTrue(body.startswith("Hi,\n"), body)
        self.assertNotIn(TYPED, body)
        self.assertNotIn("typed.username", body)

    def test_provider_notice_template_is_the_project_file(self):
        user = User(username="typed.username", display_name=TYPED)
        template = get_template("account/email/password_reset_no_password_message.txt")
        project_file = (
            Path(__file__).resolve().parents[1]
            / "templates/account/email/password_reset_no_password_message.txt"
        )
        self.assertEqual(Path(template.origin.name), project_file)
        body = template.render({"user": user, "provider": "GitHub"})
        self.assertNotIn(TYPED, body)
        self.assertNotIn("typed.username", body)


class DisplayNameWriteTests(TestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        self.user = User.objects.create_user(username="writer", password=PASSWORD)
        self.client = APIClient()
        self.client.force_login(self.user)

    def test_profile_refuses_control_characters_and_line_breaks(self):
        for url in NAME_URLS:
            for value in REFUSED:
                with self.subTest(url=url, value=value):
                    response = self.client.patch(url, {"display_name": value}, format="json")
                    self.assertEqual(response.status_code, 400)
                    self.assertIn("display_name", response.json())
        self.user.refresh_from_db()
        self.assertEqual(self.user.display_name, "")

    def test_profile_accepts_ordinary_names(self):
        for value in ACCEPTED:
            with self.subTest(value=value):
                response = self.client.patch(NAME_URLS[0], {"display_name": value}, format="json")
                self.assertEqual(response.status_code, 200, response.content)

    def test_a_stored_name_does_not_block_other_changes(self):
        User.objects.filter(pk=self.user.pk).update(display_name=MULTILINE)
        for url in NAME_URLS:
            for body in ({"timezone": "UTC"}, {"display_name": MULTILINE, "timezone": "UTC"}):
                with self.subTest(url=url, body=body):
                    response = self.client.patch(url, body, format="json")
                    self.assertEqual(response.status_code, 200, response.content)
        self.user.refresh_from_db()
        self.assertEqual(self.user.display_name, MULTILINE)

    def test_provider_sign_up_name(self):
        data = {"signup_id": "x", "username": "newperson", "email": "new@one.example"}
        for value in REFUSED:
            with self.subTest(value=value):
                form = SocialSignupSerializer(data={**data, "name": value})
                self.assertFalse(form.is_valid())
                self.assertIn("name", form.errors)
        self.assertTrue(SocialSignupSerializer(data={**data, "name": "Ann Lee"}).is_valid())

    def test_django_admin_has_no_display_name_field(self):
        from django.contrib import admin

        from accounts.admin import VisibanUserAdmin

        model_admin = VisibanUserAdmin(User, admin.site)
        fieldsets = [*model_admin.fieldsets, *model_admin.add_fieldsets]
        self.assertNotIn("display_name", str([opts["fields"] for _, opts in fieldsets]))

    def test_admin_api_ignores_display_name(self):
        admin_user = User.objects.create_user(username="boss", password=PASSWORD, is_site_admin=True)
        client = APIClient()
        client.force_login(admin_user)
        response = client.patch(
            f"/api/v1/admin/users/{self.user.pk}/", {"display_name": MULTILINE}, format="json"
        )
        self.assertLess(response.status_code, 500)
        created = client.post(
            "/api/v1/admin/users/",
            {"username": "made", "email": "made@one.example", "password": PASSWORD,
             "display_name": MULTILINE},
            format="json",
        )
        self.assertEqual(created.status_code, 201, created.content)
        self.assertEqual(
            list(User.objects.filter(username__in=["writer", "made"]).values_list("display_name", flat=True)),
            ["", ""],
        )
