# Nature Hand Symphony

Interactive hand-tracking ambient sound mixer. Each fingertip controls a procedural nature sound:

- Thumb: flowing river
- Index: forest birds
- Middle: soft rainfall
- Ring: wind through trees
- Pinky: ocean waves and night crickets

## Run

```powershell
npm start
```

Open `http://localhost:4173`, allow camera access, then tap `Start Sound`.

Close your hand to stop all sounds. Raise one finger to play only that finger's nature sound, or raise multiple fingers to mix them. River, birds, wind, and ocean are boosted so they stay clear against the softer rain layer.

The app uses MediaPipe Hands from jsDelivr for real-time tracking. The nature sounds are generated locally with the Web Audio API, so no audio files are required.
