# A mutant that does not compile must never count as killed. Run: python3 -I contracts/mutation/test_mutate.py
import importlib.util, os, unittest
spec = importlib.util.spec_from_file_location("mutate", os.path.join(os.path.dirname(os.path.abspath(__file__)), "mutate.py"))
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)

class MutateTest(unittest.TestCase):
  def test_build_failure_is_not_a_kill(self):
    calls = []
    def run(args):
      calls.append(args[0]); return 1 if args[0] == 'build' else 1
    self.assertEqual(m.judge(run), 'nocompile')
    self.assertEqual(calls, ['build'])  # the suite is not even run

  def test_built_and_failing_suite_is_a_kill(self):
    self.assertEqual(m.judge(lambda a: 0 if a[0] == 'build' else 1), 'killed')
    self.assertEqual(m.judge(lambda a: 0), 'survived')

  def test_score_counts_compiled_mutants_only(self):
    s = m.summary(['killed', 'nocompile', 'nocompile', 'survived'])
    self.assertIn('mutants 4 compiled 2 killed 1 (compiled only) did-not-compile 2', s)
    self.assertIn('score 50.0% of compiled', s)

if __name__ == '__main__':
  unittest.main()
