import hashlib
import pathlib
import tempfile
import unittest
from unittest.mock import Mock, patch
import backup

M = "a" * 32
D = "b" * 64
TOC = b""";
;     dbname: life_prod
;     TOC Entries: 9
;     Format: CUSTOM
;     Dumped from database version: 18.7
;     Dumped by pg_dump version: 18.7
; Selected TOC Entries:
1; 2615 2200 SCHEMA - public pg_database_owner
2; 0 0 COMMENT - SCHEMA public pg_database_owner
3; 1259 42 TABLE public settings life_prod_migrator
4; 0 42 TABLE DATA public settings life_prod_migrator
5; 1259 43 TABLE public series life_prod_migrator
6; 0 43 TABLE DATA public series life_prod_migrator
7; 2606 44 CONSTRAINT public series series_pkey life_prod_migrator
8; 1259 45 INDEX public settings_idx life_prod_migrator
"""

class TestBackup(unittest.TestCase):
    def test_dynamic_toc_preserves_data(self):
        filtered = backup.filter_toc(TOC, {"settings", "series"})
        self.assertEqual(filtered, TOC.replace(b"1; 2615", b";1; 2615").replace(b"2; 0 0", b";2; 0 0"))
    def test_toc_rejects_bad(self):
        for raw in (TOC.replace(b"TABLE DATA public settings", b"TABLE DATA other settings"),
                    TOC.replace(b"life_prod_migrator", b"postgres"),
                    TOC.replace(b"TABLE DATA public series", b"SEQUENCE public series"),
                    TOC.replace(b"6; 0 43", b"4; 0 43"),
                    TOC.replace(b"18.7", b"17.0"), TOC.replace(b"1; 2615", b";1; 2615"),
                    TOC + b"9; 1259 50 TABLE public foreign_record life_prod_migrator\n",
                    TOC.replace(b"; Selected TOC Entries:", b"99; 1259 44 INDEX public header_idx life_prod_migrator\n; Selected TOC Entries:"),
                    TOC.replace(b"; Selected TOC Entries:", b";99; 1259 44 INDEX public header_idx life_prod_migrator\n; Selected TOC Entries:"),
                    TOC + b"9; 1259 46 INDEX public settings_idx life_prod_migrator\n",
                    TOC + b"9; 2606 46 CONSTRAINT public series series_pkey life_prod_migrator\n",
                    TOC.replace(b"TOC Entries: 9", b"TOC Entries: 1")):
            with self.subTest(raw=hashlib.sha256(raw).hexdigest()), self.assertRaises(ValueError):
                backup.filter_toc(raw, {"settings", "series"})
    def test_native_bound_and_abandoned_session(self):
        db = backup.Database.__new__(backup.Database)
        db.cid = "a"*64
        db.session = "life-backup-" + "7"*32
        normal = db.command("pg_restore")
        snap = db.psql(snapshot_session=True)
        self.assertIn("exec timeout -k 5s", normal[6])
        self.assertIn("240s", normal)
        self.assertIn("1800s", snap)
        self.assertTrue(any("transaction_timeout=230s" in x and "lock_timeout=15s" in x for x in normal))
        self.assertTrue(any("transaction_timeout=1770s" in x and "idle_in_transaction_session_timeout=270s" in x for x in snap))
        self.assertIn(db.session, normal)
        with patch.object(db, "sql", side_effect=["1", "t", "0"]) as sql:
            with self.assertRaises(ValueError): db.verify_sessions_ended()
            self.assertEqual(sql.call_count, 3)
            self.assertIn("pg_terminate_backend", sql.call_args_list[1].args[0])
            self.assertIn("pid<>pg_backend_pid()", sql.call_args_list[1].args[0])
            self.assertIn(db.session, sql.call_args_list[1].args[0])
        with patch.object(db, "sql", side_effect=["1", "f", "1"]):
            with self.assertRaisesRegex(ValueError, "could not be proven closed"): db.verify_sessions_ended()
        with patch.object(db, "sql", return_value="0") as sql:
            db.verify_sessions_ended()
            self.assertEqual(sql.call_count, 1)
    def test_manifest(self):
        m = {"format":1,"created":1,"source_marker":M,"dump":{"size":1,"sha256":D},
             "tables":{"series":{"rows":0,"sha256":D}}}
        backup.validate_manifest(m)
        for bad in ({"format":2}, {"source_marker":"unknown"}, {"tables":{}}, {"dump":{"size":0,"sha256":D}}):
            with self.assertRaises(ValueError):
                backup.validate_manifest({**m, **bad})
    def test_private_modes_and_symlink(self):
        with tempfile.TemporaryDirectory() as d:
            p = pathlib.Path(d) / "key"
            p.write_text("test")
            p.chmod(0o600)
            self.assertEqual(backup.private(p), p)
            p.chmod(0o644)
            with self.assertRaises(ValueError): backup.private(p)
            p.chmod(0o600)
            link = pathlib.Path(d) / "link"
            link.symlink_to(p)
            with self.assertRaises(ValueError): backup.private(link)
    def test_wrong_sha_and_source_target_rejection_precedes_decrypt(self):
        source, db = Mock(), Mock()
        source.cid, source.marker, source.volume, source.net = "a", M, "source", "net1"
        db.cid, db.marker, db.volume, db.net, db.peers = "b", "c"*32, "target", "net2", {"b"}
        with tempfile.TemporaryDirectory() as d:
            p = pathlib.Path(d) / "archive"
            p.write_bytes(b"synthetic ciphertext")
            p.chmod(0o600)
            with patch.object(backup, "execute") as execute:
                with self.assertRaises(ValueError): backup.recover(db, source, M, p, p, D, pathlib.Path(d))
                self.assertFalse(execute.called)
                db.net = "net1"
                with self.assertRaises(ValueError): backup.recover(db, source, M, p, p, hashlib.sha256(p.read_bytes()).hexdigest(), pathlib.Path(d))
                self.assertFalse(execute.called)

if __name__ == "__main__":
    unittest.main()
