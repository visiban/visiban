"""``MEDIA_STORAGE`` and ``MEDIA_S3_*`` are checked at startup (#1466)."""

import os
import pathlib
import subprocess
import sys

from django.core.exceptions import ImproperlyConfigured
from django.test import SimpleTestCase

from visiban.settings import _validate_media_s3

BACKEND = pathlib.Path(__file__).resolve().parents[2]
SENTINEL = "sentinel-value-1466"

VALID = {
    "required": True,
    "bucket": "visiban-media",
    "region": "eu-west-1",
    "endpoint_url": "",
    "access_key_id": "",
    "secret_access_key": "",
}


class ValidateMediaS3Tests(SimpleTestCase):
    def refused(self, names, **changes):
        with self.assertRaises(ImproperlyConfigured) as caught:
            _validate_media_s3(**{**VALID, **changes})
        for name in names:
            self.assertIn(name, str(caught.exception))
        self.assertNotIn(SENTINEL, str(caught.exception))

    def test_bucket_and_region_are_enough(self):
        values = _validate_media_s3(**VALID)
        self.assertEqual(values["MEDIA_S3_BUCKET"], "visiban-media")
        self.assertEqual(values["MEDIA_S3_REGION"], "eu-west-1")

    def test_an_endpoint_without_a_region_gets_the_default_region(self):
        for url in ("http://minio:9000", "https://s3.example.com/storage/v1/s3", "https://[::1]:9000"):
            with self.subTest(url=url):
                values = _validate_media_s3(**{**VALID, "region": "", "endpoint_url": url})
                self.assertEqual(values["MEDIA_S3_REGION"], "us-east-1")
                self.assertEqual(values["MEDIA_S3_ENDPOINT_URL"], url)

    def test_s3_without_a_bucket_is_refused(self):
        self.refused(["MEDIA_S3_BUCKET"], bucket="")

    def test_without_a_bucket_the_other_values_are_ignored_on_local_disk(self):
        values = _validate_media_s3(
            required=False, bucket="", region="not a region", endpoint_url="nonsense",
            access_key_id="only-one", secret_access_key="",
        )
        self.assertEqual(set(values.values()), {""})

    def test_a_bucket_is_checked_before_the_switch(self):
        self.refused(["MEDIA_S3_REGION", "MEDIA_S3_ENDPOINT_URL"], required=False, region="")

    def test_a_bucket_that_is_not_a_plain_name_is_refused(self):
        for bucket in (f"s3://{SENTINEL}", f"{SENTINEL}/path", f"arn:aws:s3:::{SENTINEL}", f"{SENTINEL} ", "ab"):
            with self.subTest(bucket=bucket):
                self.refused(["MEDIA_S3_BUCKET"], bucket=bucket)

    def test_a_bad_region_is_refused(self):
        self.refused(["MEDIA_S3_REGION"], region=f"{SENTINEL}/x")

    def test_a_bad_endpoint_is_refused(self):
        for url in (
            f"{SENTINEL}:9000",
            f"ftp://{SENTINEL}",
            "https://",
            f"https://user:{SENTINEL}@minio:9000",
            f"https://{SENTINEL}@minio:9000",
            f"https://minio:9000/?token={SENTINEL}",
            f"https://minio:9000/#{SENTINEL}",
            "https://minio:9000/?",
            f"https://minio:{SENTINEL}",
            "https://minio:99999",
            f"https://minio:9000/{SENTINEL}\n",
        ):
            with self.subTest(url=url):
                self.refused(["MEDIA_S3_ENDPOINT_URL"], endpoint_url=url)

    def test_one_key_without_the_other_is_refused(self):
        both = ["MEDIA_S3_ACCESS_KEY_ID", "MEDIA_S3_SECRET_ACCESS_KEY"]
        self.refused(both, access_key_id=SENTINEL)
        self.refused(both, secret_access_key=SENTINEL)

    def test_a_key_with_a_line_break_is_refused(self):
        self.refused(["MEDIA_S3_ACCESS_KEY_ID"], access_key_id=f"{SENTINEL}\n", secret_access_key="x")
        self.refused(["MEDIA_S3_SECRET_ACCESS_KEY"], access_key_id="x", secret_access_key=f"{SENTINEL}\n")


class StartupTests(SimpleTestCase):
    """A fresh process, because settings are read once."""

    PROGRAM = (
        "import django, sys; django.setup()\n"
        "from django.core.files.storage import default_storage as s\n"
        "import boards.views, visiban.urls\n"
        "print(s.__class__.__name__, type(s._wrapped).__name__ if hasattr(s, '_wrapped') else '',"
        " s.url('attachments/2027/01/a b'),"
        " sorted({m.split('.')[0] for m in sys.modules} & {'boto3', 'botocore', 's3transfer'}))\n"
    )

    def start(self, **extra):
        env = {k: v for k, v in os.environ.items() if not k.startswith(("MEDIA_", "AWS_"))}
        env.update({"DJANGO_SETTINGS_MODULE": "visiban.settings", "PYTHONWARNINGS": "ignore", **extra})
        return subprocess.run(
            [sys.executable, "-c", self.PROGRAM], cwd=BACKEND, env=env, capture_output=True, text=True, timeout=120,
        )

    def test_the_default_is_local_disk_and_never_imports_boto3(self):
        for extra in ({}, {"MEDIA_STORAGE": ""}, {"MEDIA_STORAGE": "local"}):
            with self.subTest(extra=extra):
                done = self.start(**extra)
                self.assertEqual(done.returncode, 0, done.stderr)
                self.assertIn("FileSystemStorage /media/attachments/2027/01/a%20b []", done.stdout)

    def test_s3_starts_with_no_network_call_and_no_boto3_import(self):
        # Port 9 refuses connections, so a request at startup would fail here.
        done = self.start(
            MEDIA_STORAGE="s3", MEDIA_S3_BUCKET="visiban-media", MEDIA_S3_ENDPOINT_URL="http://127.0.0.1:9",
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn("S3MediaStorage /media/attachments/2027/01/a%20b []", done.stdout)

    def test_an_unknown_value_stops_startup(self):
        for value in ("S3", "s3 ", SENTINEL):
            with self.subTest(value=value):
                done = self.start(MEDIA_STORAGE=value)
                self.assertNotEqual(done.returncode, 0)
                self.assertIn("MEDIA_STORAGE must be local or s3.", done.stderr)
                self.assertNotIn(SENTINEL, done.stderr)

    def test_a_secret_that_starts_with_a_dollar_sign_is_used_as_it_is(self):
        program = "import django; django.setup(); from django.conf import settings; print(settings.MEDIA_S3_SECRET_ACCESS_KEY)"
        env = {
            **os.environ, "DJANGO_SETTINGS_MODULE": "visiban.settings", "MEDIA_S3_BUCKET": "visiban-media",
            "MEDIA_S3_REGION": "eu-west-1", "MEDIA_S3_ACCESS_KEY_ID": "id", "MEDIA_S3_SECRET_ACCESS_KEY": "$HOME",
        }
        done = subprocess.run([sys.executable, "-c", program], cwd=BACKEND, env=env, capture_output=True, text=True)
        self.assertEqual(done.stdout.strip().splitlines()[-1:], ["$HOME"], done.stderr)
