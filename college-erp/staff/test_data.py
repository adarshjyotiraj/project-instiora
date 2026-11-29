"""Pure staff calculations that must match the student API."""

import unittest

from data import attendance_summary


class AttendanceSummaryTests(unittest.TestCase):
    def test_half_tenth_rounds_up_like_student_api(self):
        records = [{"status": "Present"}] * 9 + [{"status": "Absent"}] * 7
        self.assertEqual(attendance_summary(records)["percentage"], 56.3)

    def test_division_error_does_not_round_half_tenths_down(self):
        for present, percentage in [(201, 50.3), (203, 50.8)]:
            with self.subTest(present=present):
                records = [{"status": "Present"}] * present + [{"status": "Absent"}] * (400 - present)
                self.assertEqual(attendance_summary(records)["percentage"], percentage)

    def test_excludes_unmarked_and_no_lecture(self):
        records = [{"status": status} for status in
                   ["Present", "Absent", "NotMarked", "NoLecture"]]
        self.assertEqual(attendance_summary(records),
                         {"present": 1, "absent": 1, "total": 2, "percentage": 50.0})

    def test_no_recorded_classes_has_zero_percentage(self):
        self.assertEqual(attendance_summary([])["percentage"], 0.0)


if __name__ == "__main__":
    unittest.main()
