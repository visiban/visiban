"""Both backend images cap glibc's malloc arenas (#2879).

The release image is built from ``Dockerfile``, not only ``Dockerfile.prod``,
so a setting added to one alone never ships.
"""
from pathlib import Path

from django.test import SimpleTestCase

_BACKEND = Path(__file__).resolve().parents[2]


class MallocArenaImageTests(SimpleTestCase):
    def test_both_images_set_the_arena_cap(self):
        for name in ("Dockerfile", "Dockerfile.prod"):
            with self.subTest(dockerfile=name):
                text = (_BACKEND / name).read_text()
                # The runtime stage is what ships; an ENV in the builder would not.
                runtime = text.rsplit("\nFROM ", 1)[1]
                self.assertIn("\nENV MALLOC_ARENA_MAX=2\n", runtime)
