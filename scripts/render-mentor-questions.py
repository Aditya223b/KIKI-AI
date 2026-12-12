"""Render the fixed onboarding prompts through the WhatsApp worker's KIKI_API_URL."""
import json
import os
import shutil
import subprocess
import tempfile
import urllib.request
from pathlib import Path

root = Path(__file__).resolve().parents[1]
questions = json.loads((root / "web/src/mentorQuestions.json").read_text())
output = root / "web/public/mentor-voice"
output.mkdir(parents=True, exist_ok=True)
base = os.environ.get("KIKI_API_URL", "http://127.0.0.1:3000").rstrip("/")
with tempfile.TemporaryDirectory() as temp:
    stage = Path(temp)
    for step, (english, hindi) in enumerate(questions, 1):
        prompts = {"both": english + " " + hindi} if step == 1 else {
            "en": english, "hi": hindi, "both": hindi + " " + english
        }
        for language, prompt in prompts.items():
            req = urllib.request.Request(base + "/api/tts", data=json.dumps({"text": prompt}).encode(),
                                         headers={"Content-Type": "application/json"})
            with urllib.request.urlopen(req, timeout=90) as response:
                audio = response.read()
            source = stage / "source.wav"
            source.write_bytes(audio)
            target = stage / f"{step}-{language}.m4a"
            if shutil.which("afconvert"):
                command = ["afconvert", "-f", "m4af", "-d", "aac", "-b", "64000", str(source), str(target)]
            else:
                command = ["ffmpeg", "-loglevel", "error", "-y", "-i", str(source), "-c:a", "aac", "-b:a", "64k", str(target)]
            subprocess.run(command, check=True)
    for clip in stage.glob("*.m4a"):
        shutil.copyfile(clip, output / clip.name)
