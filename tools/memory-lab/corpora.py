"""Local adapters. Gold identifiers never become features or ranking tie breakers."""
import ast
import collections
import hashlib
import json
import re
import zipfile
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, List


@dataclass(frozen=True)
class Question:
    key: str
    text: str
    kind: str
    gold: Dict[int, int]  # row -> positive relevance, scorer only
    excluded: int = -1


@dataclass(frozen=True)
class Block:
    key: str
    docs: List[str]
    queries: List[Question]
    language: str = 'en'
    starts: tuple = (0,)


MEMORY = ['lme', 'locomo', 'timl-zh', 'timl-en', 'perlt-dialogue', 'qmsum', 'qmsum-val', 'qmsum-train']
DOCUMENT = ['scifact', 'nfcorpus', 'arguana', 'scidocs', 'fiqa']


def assemble(key, docs, questions, counts, language='en', omit_self=False, starts=(0,)):
    positions = {uid: i for i, (uid, _) in enumerate(docs)}
    if len(positions) != len(docs):
        raise ValueError('ambiguous document IDs')
    rows = []
    for uid, text, kind, sources, omit in questions:
        counts['total'] += 1
        if omit:
            counts[omit] += 1
        elif not sources or any(s not in positions for s in sources):
            counts['unresolved'] += 1
        elif not text.strip():
            counts['empty_question'] += 1
        else:
            gold = {positions[s]: gain for s, gain in sources.items()}
            rows.append(Question(str(uid), text, str(kind), gold,
                                 positions.get(uid, -1) if omit_self else -1))
    if len(set(r.key for r in rows)) != len(rows):
        raise ValueError('ambiguous question IDs')
    counts['scored'] += len(rows)
    return Block(key, [text for _, text in docs], rows, language, tuple(starts))


def longmem(path, counts):
    for i, item in enumerate(json.loads((path / 'longmemeval_s_cleaned.json').read_bytes())):
        # A few sessions have repeated IDs. Treat each position as distinct,
        # resolve evidence only when its position is unambiguous.
        ids = item['haystack_session_ids']
        docs = [(j, '\n'.join(t['content'] for t in turns))
                for j, turns in enumerate(item['haystack_sessions'])]
        assert len(docs) == len(ids)
        gold = set(item['answer_session_ids'])
        reason = 'abstention' if item['question_id'].endswith('_abs') else None
        if not reason and any(ids.count(uid) != 1 for uid in gold):
            reason = 'ambiguous_id'
        refs = {j: 1 for j, uid in enumerate(ids) if uid in gold}
        rows = [(i, item['question'], item['question_type'], refs, reason)]
        yield assemble(str(i), docs, rows, counts)


def locomo(path, counts):
    for i, item in enumerate(json.loads((path / 'locomo10.json').read_bytes())):
        conv = item['conversation']
        sessions = sorted((k for k in conv if re.fullmatch('session_[0-9]+', k)),
                          key=lambda k: int(k[8:]))
        docs = [(t['dia_id'], t['speaker'] + ': ' + t['text'])
                for s in sessions for t in conv[s]]
        queries = []
        for j, q in enumerate(item['qa']):
            reason = 'adversarial' if q['category'] == 5 else None
            # Strict evaluation: do not guess at damaged evidence labels.
            queries.append((j, q['question'], q['category'],
                            dict.fromkeys(q.get('evidence', []), 1), reason))
        starts = [j for j, (uid, _) in enumerate(docs) if not j or
                  uid.split(':')[0] != docs[j-1][0].split(':')[0]]
        yield assemble(str(i), docs, queries, counts, starts=starts)


def timl(path, counts, lang):
    with zipfile.ZipFile(path / 'TimlMemBench.zip') as archive:
        def read(name):
            fname = next(k for k in archive.namelist() if k.endswith(
                f'/data/timlmembench/{lang}/canonical/{name}.jsonl'))
            with archive.open(fname) as f:
                yield from map(json.loads, f)
        pool = collections.defaultdict(list)
        starts = collections.defaultdict(list)
        for s in read('sessions'):
            starts[s['world_id']].append(len(pool[s['world_id']]))
            for t in s['turns']:
                pool[s['world_id']].append((t['turn_id'], t['speaker_id'] + ': ' + t['text']))
        queries = collections.defaultdict(list)
        for j, q in enumerate(read('questions')):
            queries[q['world_id']].append((
                j, q['prompt'], q['question_type'], dict.fromkeys(q['evidence_turn_ids'], 1),
                'abstention' if q['unanswerable'] else None))
        for i, (world, qs) in enumerate(queries.items()):
            yield assemble(str(i), pool[world], qs, counts, lang, starts=starts[world])


def lines(tree):
    if isinstance(tree, str):
        yield tree
    elif isinstance(tree, list):
        for value in tree:
            yield from lines(value)
    else:
        raise ValueError('unexpected dialogue format')


def perlt(path, counts):
    with zipfile.ZipFile(path / 'PerLTQA.zip') as archive:
        def read(name):
            return json.loads(archive.read(next(k for k in archive.namelist()
                                                if k.endswith('/Dataset/zh/' + name + '.json'))))
        memories = read('perltmem')
        for i, personal in enumerate(read('perltqa')):
            for j, (name, groups) in enumerate(personal.items()):
                # Protagonists can share a name. Resolve the owner by the
                # dialogue key prefix, never by searching for the answer.
                dialog = groups['dialogues']
                candidates = [m for m in memories if m['profile']['Protagonist'] == name
                              and set(dialog).intersection(m['dialogues'])]
                if len(candidates) != 1:
                    count = sum(len(g) for g in dialog.values())
                    counts['ambiguous_owner'] += count
                    counts['total'] += count
                    continue
                docs = [(uid, '\n'.join(line for turns in d['contents'].values() for line in lines(turns)))
                        for uid, d in candidates[0]['dialogues'].items()]
                rows = []
                for group in dialog.values():
                    for q in group:
                        try:
                            ids = ast.literal_eval(q['Reference Memory'])
                        except (ValueError, SyntaxError, TypeError):
                            ids = []
                        rows.append((len(rows), q['Question'], 'dialogue',
                                     dict.fromkeys(ids, 1) if isinstance(ids, list) else {}, None))
                yield assemble(f'{i}.{j}', docs, rows, counts, 'zh')


def qmsum(path, counts, split='test'):
    with zipfile.ZipFile(path / 'QMSum.zip') as archive:
        files = sorted(k for k in archive.namelist()
                       if f'/data/ALL/{split}/' in k and k.endswith('.json'))
        for i, key in enumerate(files):
            data = json.loads(archive.read(key))
            docs = [(j, str(t['speaker']) + ': ' + t['content'])
                    for j, t in enumerate(data['meeting_transcripts'])]
            rows = []
            for j, q in enumerate(data['specific_query_list']):
                refs = {t: 1 for left, right in q.get('relevant_text_span', [])
                        for t in range(int(left), int(right) + 1)}
                rows.append((j, q['query'], 'specific', refs, None))
            for j, q in enumerate(data['general_query_list']):
                rows.append(('g' + str(j), q['query'], 'general', {}, 'general'))
            yield assemble(str(i), docs, rows, counts)


def beir(path, counts, name):
    with zipfile.ZipFile(path / (name + '.zip')) as z:
        refs = collections.defaultdict(dict)
        with z.open(f'{name}/qrels/test.tsv') as f:
            next(f)
            for line in f:
                qid, did, value = line.decode().strip().split('\t')
                if int(value) > 0 and qid != did:
                    refs[qid][did] = int(value)
        with z.open(f'{name}/corpus.jsonl') as f:
            docs = [(r['_id'], ((r.get('title') or '') + '\n' + r['text']).strip())
                    for r in map(json.loads, f)]
        with z.open(f'{name}/queries.jsonl') as f:
            qs = [(q['_id'], q['text'], 'test', refs[q['_id']], None)
                  for q in map(json.loads, f) if q['_id'] in refs]
        assert len(qs) == len(refs)
        # Match BEIR's exclusion of identical query and document IDs.
        yield assemble('corpus', docs, qs, counts, omit_self=True)


def load(path, name):
    counts = collections.Counter()
    path = Path(path)
    if name in DOCUMENT:
        source = beir(path, counts, name)
    elif name in ('qmsum-val', 'qmsum-train'):
        source = qmsum(path, counts, name.split('-')[1])
    elif name in ('timl-zh', 'timl-en'):
        source = timl(path, counts, name[-2:])
    else:
        source = {'lme': longmem, 'locomo': locomo, 'perlt-dialogue': perlt, 'qmsum': qmsum}[name](path, counts)
    blocks = [b for b in source if b.queries]
    if not blocks or counts['total'] != sum(v for k, v in counts.items() if k != 'total'):
        raise ValueError(f'{name}: no scored questions or inconsistent counts: {counts}')
    return blocks, dict(counts)


def signature(blocks):
    h = hashlib.sha256()
    for block in blocks:
        for value in (block.key, block.language, block.docs, [q.text for q in block.queries]):
            h.update(json.dumps(value, ensure_ascii=False).encode())
    return h.hexdigest()
