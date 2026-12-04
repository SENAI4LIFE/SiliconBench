import pathlib
import runpy
import sys
import unittest
from io import StringIO
from unittest.mock import patch


package = runpy.run_path(str(pathlib.Path(__file__).resolve().parents[2] / "tools" / "cli" / "package_project.py"))


class SourceManifestTests(unittest.TestCase):
    def test_explicit_manifest_never_falls_back_to_qsf_sources(self):
        text = 'set_global_assignment -name VHDL_FILE hidden.vhd\nset_global_assignment -name TOP_LEVEL_ENTITY t\n'
        with patch("builtins.open", side_effect=lambda *a, **kw: StringIO(text)), patch("os.path.isfile", return_value=True):
            with patch.object(sys, "argv", ["package_project.py", "project.qsf", "--source-manifest", "[]"]):
                with self.assertRaisesRegex(SystemExit, "No VHDL_FILE"):
                    package["main"]()
            source = str(pathlib.Path("validated.vhd").resolve())
            self.assertEqual(package["read_qsf"]("project.qsf", [source])[1], [source])


if __name__ == "__main__":
    unittest.main()
