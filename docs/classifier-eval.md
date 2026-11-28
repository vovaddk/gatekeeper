# Classifier evaluation

Synthetic dataset: 3000 messages (1014 spam, 1986 ham) in Ukrainian, Russian and English. Reproduce with `npm run eval`.

**Unseen campaigns** (general chat; 5-fold split by campaign, so every test message comes from a template the model never saw, in any language):

| | Precision | Recall | F1 | False-positive rate |
| --- | ---: | ---: | ---: | ---: |
| Naive Bayes alone (p ≥ 0.5) | 91.8% | 95.8% | 93.7% | 4.3% |
| Rules alone (confidence ≥ 0.5) | 91.3% | 63.5% | 73.9% | 2.9% |
| Combined → report (≥ 0.5) | 88.8% | 96.8% | 92.5% | 6.3% |
| Combined → delete (≥ 0.8) | 96.6% | 92.9% | 94.7% | 1.6% |

**Known campaigns** (general chat; random stratified 70/30 split, 5 seeds):

| | Precision | Recall | F1 | False-positive rate |
| --- | ---: | ---: | ---: | ---: |
| Naive Bayes alone (p ≥ 0.5) | 100.0% | 100.0% | 100.0% | 0.0% |
| Rules alone (confidence ≥ 0.5) | 91.8% | 58.9% | 71.7% | 2.8% |
| Combined → report (≥ 0.5) | 95.0% | 100.0% | 97.4% | 2.8% |
| Combined → delete (≥ 0.8) | 99.8% | 100.0% | 99.9% | 0.1% |

**By language** (unseen campaigns, combined ≥ 0.5):

| | Precision | Recall | F1 | False-positive rate |
| --- | ---: | ---: | ---: | ---: |
| English | 91.6% | 99.0% | 94.8% | 5.3% |
| Ukrainian | 88.3% | 95.6% | 91.6% | 6.5% |
| Russian | 87.6% | 96.7% | 91.8% | 7.2% |

**Learning curve** (unseen campaigns, naive Bayes alone, by number of training verdicts):

| Training messages | Precision | Recall | F1 |
| ---: | ---: | ---: | ---: |
| 30 | 85.1% | 88.8% | 86.4% |
| 60 | 86.4% | 91.3% | 88.3% |
| 120 | 90.4% | 92.4% | 91.3% |
| 250 | 92.1% | 95.2% | 93.6% |
| 500 | 93.3% | 95.2% | 94.2% |
| 1000 | 92.8% | 95.7% | 94.1% |

**Per-chat model** (crypto traders' chat, naive Bayes alone, 50/50 split of that chat):

| | Precision | Recall | F1 | False-positive rate |
| --- | ---: | ---: | ---: | ---: |
| Global model only | 83.7% | 100.0% | 91.1% | 8.9% |
| Global + this chat's verdicts (×3) | 100.0% | 100.0% | 100.0% | 0.0% |
| This chat's verdicts only | 99.2% | 99.8% | 99.5% | 0.4% |
