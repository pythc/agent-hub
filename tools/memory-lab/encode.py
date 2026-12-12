"""Encode text only. Cache is local, reusable by pure single-encoder experiments."""
import argparse
import hashlib
import json
import os
from pathlib import Path
from time import perf_counter
import numpy as np
from corpora import load, signature


def model_hash(model):
    h = hashlib.sha256()
    for p in sorted(Path(model).iterdir()):
        if p.suffix in {'.json', '.txt', '.safetensors'}:
            h.update(p.name.encode())
            h.update(p.read_bytes())
    return h.hexdigest()


class Encoder:
    def __init__(self, path, device):
        import torch
        from transformers import AutoModel, AutoTokenizer
        self.torch = torch
        self.device = device
        self.digest = model_hash(path)
        self.tokenizer = AutoTokenizer.from_pretrained(path, local_files_only=True, trust_remote_code=False)
        self.model = AutoModel.from_pretrained(path, local_files_only=True, trust_remote_code=False,
                                               use_safetensors=True).eval().to(device)
        if device == 'mps':
            self.model.half()
        self.torch.set_num_threads(5)

    def run(self, batch):
        torch = self.torch
        ids = np.zeros((len(batch), max(len(b) for b in batch)), dtype=np.int64)
        mask = np.zeros_like(ids)
        ids.fill(self.tokenizer.pad_token_id)
        for i, v in enumerate(batch):
            ids[i, :len(v)] = v
            mask[i, :len(v)] = 1
        with torch.inference_mode():
            arr = self.model(input_ids=torch.from_numpy(ids).to(self.device),
                             attention_mask=torch.from_numpy(mask).to(self.device))
            data = arr.last_hidden_state[:, 0].float().cpu().numpy()
        if not np.isfinite(data).all() or (np.linalg.norm(data, axis=1) < 1e-8).any():
            raise ValueError('invalid embedding')
        return data / np.linalg.norm(data, axis=1, keepdims=True)

    def embed(self, texts, batch, query=False, width=254):
        t = self.tokenizer
        vectors = {}
        prefix = ('Represent this sentence for searching relevant passages: '
                  if t.vocab_size == 30522 else '为这个句子生成表示以用于检索相关文章：')
        for start in range(0, len(texts), 512):
            raw = [(prefix if query else '') + text for text in texts[start:start + 512]]
            ids = t(raw, add_special_tokens=False, verbose=False)['input_ids']
            jobs, outputs = [], []
            for i, values in enumerate(ids):
                parts = [values[:510]] if query else [
                    values[k:k + width] for k in range(0, len(values), width)] or [[]]
                outputs.append(np.zeros((len(parts), self.model.config.hidden_size), dtype=np.float32))
                jobs.extend((i, j, [t.cls_token_id, *v, t.sep_token_id]) for j, v in enumerate(parts))
            jobs.sort(key=lambda v: len(v[2]))
            for offset in range(0, len(jobs), batch):
                queue = jobs[offset:offset + batch]
                arr = self.run([j[2] for j in queue])
                for (a, b, _), vec in zip(queue, arr):
                    outputs[a][b] = vec
            for text, out in zip(texts[start:start + 512], outputs):
                vectors[text] = out
            if start % 2560 == 0:
                print('queries' if query else 'documents', start, '/', len(texts), flush=True)
        return vectors


def prepare(encoder, name, args):
    start = perf_counter()
    blocks, counts = load(args.data, name)
    fingerprint = signature(blocks)
    target = args.cache / (name + '.npz')
    if target.exists():
        with np.load(target, allow_pickle=False) as previous:
            if (str(previous['signature']) == fingerprint and
                    str(previous['model']) == encoder.digest and
                    str(previous['device']) == args.device):
                print('cached', name, flush=True)
                return
        raise ValueError('cache mismatch, use an empty cache directory')
    docs = [d for b in blocks for d in b.docs]
    queries = [q.text for b in blocks for q in b.queries]
    unique = list(dict.fromkeys(docs))
    print(name, counts, len(unique), 'unique documents', flush=True)
    encoded = encoder.embed(unique, args.batch)
    q = encoder.embed(list(dict.fromkeys(queries)), args.batch, True)
    data = np.concatenate([encoded[d] for d in docs])
    sizes = np.array([len(encoded[d]) for d in docs], dtype=np.int32)
    query_array = np.concatenate([q[x] for x in queries])
    duration = perf_counter() - start
    tmp = target.with_suffix('.tmp.npz')
    np.savez(tmp, docs=data, lengths=sizes, queries=query_array, signature=fingerprint,
             model=encoder.digest, device=args.device, seconds=duration)
    os.replace(tmp, target)
    print(name, 'shapes', data.shape, query_array.shape, 'seconds', round(duration, 2), flush=True)


def main():
    p = argparse.ArgumentParser()
    p.add_argument('--data', type=Path, required=True)
    p.add_argument('--cache', type=Path, required=True)
    p.add_argument('--model', type=Path, required=True)
    p.add_argument('--device', default='cpu', choices=['cpu', 'mps', 'cuda'])
    p.add_argument('--batch', type=int, default=64)
    p.add_argument('datasets', nargs='+')
    args = p.parse_args()
    args.cache.mkdir(exist_ok=True, parents=True)
    encoder = Encoder(args.model, args.device)
    for name in args.datasets:
        prepare(encoder, name, args)


if __name__ == '__main__':
    main()
