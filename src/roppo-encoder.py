"""Optional offline CLS encoder for local BERT-compatible safetensors."""
import json
import sys

import torch
from transformers import AutoModel, AutoTokenizer

directory = sys.argv[1]
torch.set_num_threads(2)
tokenizer = AutoTokenizer.from_pretrained(directory, local_files_only=True, trust_remote_code=False)
model = AutoModel.from_pretrained(directory, local_files_only=True, trust_remote_code=False, use_safetensors=True).eval()
with torch.inference_mode():
    for line in sys.stdin:
        request = json.loads(line)
        data = tokenizer(request["input"], return_tensors="pt", padding=True, truncation=True, max_length=256)
        vectors = model(**data).last_hidden_state[:, 0]
        print(json.dumps({"id": request["id"], "vectors": vectors.tolist()}, allow_nan=False))
        del request, data, vectors, line
