#!/usr/bin/env python3
"""Verify real pixel movement in the UIKit-hosted review app (requires Pillow).

Use a booted iPhone 17 with ui.py's Review.app. The crop excludes title/clock
and all other animated examples so only the production navigation avatar counts.
"""
import argparse
from pathlib import Path
import subprocess
import tempfile
import time
from PIL import Image, ImageChops

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--device', required=True)
parser.add_argument('--app', required=True)
parser.add_argument('--crop', nargs=4, type=int, default=[520, 190, 690, 330])
args = parser.parse_args()
root = Path(tempfile.mkdtemp(prefix='agent-motion-frames-'))
bundle = 'local.review.AgentActivity'

def sim(*command, check=True):
    return subprocess.run(['xcrun', 'simctl', *command], check=check, capture_output=True, text=True)

def launch(*arguments):
    sim('terminate', args.device, bundle, check=False)
    sim('launch', args.device, bundle, *arguments)
    time.sleep(2)

def frames(name, moving, crop=None):
    images = []
    for index in range(3):
        path = root / f'{name}-{index}.png'
        sim('io', args.device, 'screenshot', str(path))
        images.append(Image.open(path).convert('RGB').crop(crop or args.crop))
        time.sleep(0.35)
    differences = [ImageChops.difference(images[0], image).getbbox() is not None for image in images[1:]]
    assert all(value == moving for value in differences), f'{name}: expected moving={moving}, got {differences}'
    print(f'PASS: {name}, moving={moving}', flush=True)

sim('install', args.device, args.app)
try:
    # Option A calm header: the top avatar stays completely static during active runs
    # so it never competes with the message reading stream.
    launch('--phase', 'thinking')
    frames('thinking-static', False)
    launch('--phase', 'executing', '--streaming')
    frames('executing-streaming-static', False)
    sim('launch', args.device, 'com.apple.Preferences')
    time.sleep(0.5)
    sim('launch', args.device, bundle)
    time.sleep(1)
    frames('foreground-resume-static', False)
    for phase in ['waiting', 'failed', 'cancelled', 'succeeded']:
        launch('--phase', phase)
        frames(phase, False)
    launch('--phase', 'executing', '--dark')
    frames('dark-agent-colors-static', False)
    defaults = ['spawn', args.device, 'defaults']
    previous = sim(*defaults, 'read', 'com.apple.Accessibility', 'ReduceMotionEnabled', check=False)
    try:
        sim(*defaults, 'write', 'com.apple.Accessibility', 'ReduceMotionEnabled', '-bool', 'true')
        launch('--phase', 'executing')
        frames('reduced-motion-static', False)
    finally:
        if previous.returncode == 0:
            sim(*defaults, 'write', 'com.apple.Accessibility', 'ReduceMotionEnabled', '-bool',
                'true' if previous.stdout.strip() == '1' else 'false')
        else:
            sim(*defaults, 'delete', 'com.apple.Accessibility', 'ReduceMotionEnabled')
finally:
    sim('terminate', args.device, bundle, check=False)
    print(f'Frames: {root}', flush=True)
