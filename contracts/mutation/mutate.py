# Sampled mutation run used by the audit (Path 9). Each mutant edits one source line, runs the non-fork suite and
# restores the file; a failing suite = killed. Run it on a scratch copy of contracts/, never on a working tree:
#   python3 -I mutation/mutate.py <copy of contracts> <comma-separated src files> <sample size>
# Audit run before the Elysium port (seed 7, 80 mutants) over src/AgentVault.sol, src/AgentRegistry.sol,
# src/AgentVaultFactory.sol, src/SubscriptionRouter.sol, src/ReceiptBoard.sol, src/adapters/AdapterLib.sol,
# src/adapters/UniswapV4Adapter.sol and a venue gateway since removed (D48): 63 of 80 killed before
# test/MutationKills.t.sol, 79 of 80 after (the one survivor edits a trailing comment, an equivalent mutant).
# Port review r1 sampled src/AgentRegistry.sol and src/prices/PythPriceSource.sol: 77 of 80; the asset-timelock and
# dust round-down survivors are now killed (test_source_swap_waits_out_the_timelock, test_dust_is_valued_at_one_unit_not_zero).
# A mutant that does not compile is not a kill: each mutant is built first (forge build) and only one that builds and
# then fails the suite counts as killed; the rest are reported apart as "did not compile".
import re, subprocess, sys, random, os
FORGE=os.path.expanduser('~/.foundry/bin/forge')

def classify(build_rc, test_rc):
  """build_rc: forge build exit code; test_rc: forge test exit code (None when the build failed)."""
  if build_rc != 0: return 'nocompile'
  return 'survived' if test_rc == 0 else 'killed'

def forge_run(args):
  return subprocess.run([FORGE]+args,capture_output=True,text=True).returncode

def judge(run=forge_run):
  b = run(['build'])
  return classify(b, None if b != 0 else run(['test','--no-match-path','test/fork/*']))

def summary(results):
  n=len(results); k=sum(1 for r in results if r=='killed'); c=sum(1 for r in results if r=='nocompile')
  built=n-c
  return f"mutants {n} compiled {built} killed {k} (compiled only) did-not-compile {c} score {100*k/max(1,built):.1f}% of compiled"

def main():
  os.chdir(sys.argv[1]); files=sys.argv[2].split(',')
  ops=[(r'(?<![<>=!])>=(?!=)','<'),(r'(?<![<>=!])<=(?!=)','>'),(r'(?<![<>=!-])>(?![>=])','<='),(r'(?<![<>=!])<(?![<=])','>='),(r'==','!='),(r'!=','=='),(r'\+(?![+=])','-'),(r'(?<!-)-(?![-=>])','+'),(r'\bif \((.+)\) revert','if (false) revert'),(r'&&','||'),(r'\|\|','&&')]
  muts=[]
  for f in files:
    src=open(f).read().split('\n')
    for i,l in enumerate(src):
      s=l.strip()
      if s.startswith('//') or s.startswith('*') or s.startswith('/*') or 'pragma' in s or 'import' in s or 'emit ' in s: continue
      for pat,rep in ops:
        for m in re.finditer(pat,l):
          muts.append((f,i,m.start(),m.end(),rep if not pat.startswith(r'\bif') else None,pat))
  random.seed(7); random.shuffle(muts); muts=muts[:int(sys.argv[3])]
  results=[];surv=[];nocomp=[]
  for (f,i,a,b,rep,pat) in muts:
    orig=open(f).read(); lines=orig.split('\n'); l=lines[i]
    if rep is None: nl=re.sub(pat,'if (false) revert',l,count=1)
    else: nl=l[:a]+rep+l[b:]
    lines[i]=nl; open(f,'w').write('\n'.join(lines))
    try: v=judge()
    finally: open(f,'w').write(orig)
    results.append(v)
    if v=='survived': surv.append(f"{f}:{i+1}: {l.strip()} -> {nl.strip()}")
    elif v=='nocompile': nocomp.append(f"{f}:{i+1}: {l.strip()} -> {nl.strip()}")
  print(summary(results))
  print("survivors:"); print("\n".join(surv))
  print("did not compile (not counted as killed):"); print("\n".join(nocomp))

if __name__ == '__main__':
  main()
