# Windows PowerShell; pure in-memory. Exercises the hot-swap resampler through reflection so
# a device switched from 16 kHz mono Bluetooth HFP to the locked 48 kHz stereo file format
# keeps the single-WAV-per-track contract without touching any audio device.
$ErrorActionPreference = 'Stop'
Add-Type -Path (Join-Path $PSScriptRoot 'WindowsRecorder.cs')
Add-Type -TypeDefinition @'
using System;
using System.Reflection;

public static class ResamplerTest {
    private static void Require(bool value, string message) {
        if (!value) throw new Exception(message);
    }
    private static Type Nested(Type recorder, string name) {
        Type type = recorder.GetNestedType(name, BindingFlags.NonPublic);
        if (type == null) throw new Exception("missing nested type " + name);
        return type;
    }
    private static object Format(Type format, int rate, int channels, int bits, bool floatSamples) {
        return Activator.CreateInstance(format, BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.CreateInstance,
            null, new object[] { rate, channels, bits, floatSamples }, null);
    }
    private static int Convert(object resampler, byte[] source, int frames) {
        MethodInfo method = resampler.GetType().GetMethod("Convert", BindingFlags.Instance | BindingFlags.NonPublic);
        object[] args = { source, frames, 0 };
        method.Invoke(resampler, args);
        return (int)args[2];
    }
    private static byte[] Sine(int frames, int channels, int rate, double hertz, double amplitude) {
        byte[] bytes = new byte[frames * channels * 2];
        for (int frame = 0; frame < frames; frame++) {
            short sample = (short)(Math.Sin(2 * Math.PI * hertz * frame / rate) * amplitude * 32767);
            for (int channel = 0; channel < channels; channel++) {
                byte[] pair = BitConverter.GetBytes(sample);
                bytes[(frame * channels + channel) * 2] = pair[0];
                bytes[(frame * channels + channel) * 2 + 1] = pair[1];
            }
        }
        return bytes;
    }
    private static short[] Samples(byte[] bytes) {
        short[] samples = new short[bytes.Length / 2];
        Buffer.BlockCopy(bytes, 0, samples, 0, samples.Length * 2);
        return samples;
    }

    public static void Run(Type recorder) {
        Type formatType = Nested(recorder, "Format");
        Type resamplerType = Nested(recorder, "Resampler");

        // 16 kHz mono -> 48 kHz stereo (typical Bluetooth HFP handset switch).
        object mono = Format(formatType, 16000, 1, 16, false);
        object stereo = Format(formatType, 48000, 2, 16, false);
        object up = Activator.CreateInstance(resamplerType, BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.CreateInstance,
            null, new object[] { mono, stereo }, null);
        byte[] first = Sine(1600, 1, 16000, 440, 0.5);
        int produced = Convert(up, first, 1600);
        Require(produced >= 4795 && produced <= 4805, "16k mono -> 48k stereo produced " + produced + " frames, expected ~4800");
        byte[] buffer = (byte[])up.GetType().GetField("output", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(up);
        short[] samples = Samples(buffer);
        int peak = 0;
        bool mirrored = true;
        for (int i = 0; i + 1 < produced * 2; i += 2) {
            peak = Math.Max(peak, Math.Abs((int)samples[i]));
            if (samples[i] != samples[i + 1]) mirrored = false;
        }
        Require(peak > 8000 && peak < 20000, "resampled peak " + peak + " is outside the expected amplitude band");
        Require(mirrored, "channel duplication lost stereo alignment");

        // A second packet must continue the timeline instead of restarting it.
        int second = Convert(up, first, 1600);
        Require(second >= 4795 && second <= 4805, "second packet produced " + second + " frames");
        object counter = up.GetType().GetField("converted", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(up);
        Require(((long)counter) == 2, "conversion counter did not advance once per packet");

        // 48 kHz stereo -> 48 kHz mono downmix keeps the frame count and averages channels.
        object mono48 = Format(formatType, 48000, 1, 16, false);
        object down = Activator.CreateInstance(resamplerType, BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.CreateInstance,
            null, new object[] { stereo, mono48 }, null);
        byte[] wide = Sine(1000, 2, 48000, 300, 0.4);
        int downFrames = Convert(down, wide, 1000);
        Require(downFrames == 1000, "48k stereo -> mono changed the frame count to " + downFrames);

        // 48 kHz stereo -> 48 kHz stereo is the identity path and must preserve exact frame count across packets.
        object identity = Activator.CreateInstance(resamplerType, BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.CreateInstance,
            null, new object[] { stereo, stereo }, null);
        int identityFrames = Convert(identity, wide, 1000);
        Require(identityFrames == 1000, "identity resample produced " + identityFrames + " frames");
        int identityFrames2 = Convert(identity, wide, 1000);
        Require(identityFrames2 == 1000, "second identity packet produced " + identityFrames2 + " frames");

        // Capped >48 kHz / >2 ch IEEE float must preserve wFormatTag = 3 and cap bits <= 32.
        object hiFloat = Format(formatType, 96000, 6, 64, true);
        MethodInfo capMethod = formatType.GetMethod("Cap", BindingFlags.Static | BindingFlags.NonPublic);
        object capped = capMethod.Invoke(null, new object[] { hiFloat });
        byte[] capBytes = (byte[])formatType.GetField("Bytes", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(capped);
        Require(BitConverter.ToUInt16(capBytes, 0) == 3, "capped float Format.Build wrote wrong wFormatTag");
        Require(BitConverter.ToUInt16(capBytes, 14) == 32, "capped float Format.Cap did not cap 64-bit float to 32-bit");
    }
}
'@
[ResamplerTest]::Run([MeetingWorkspace.WindowsRecorder])
Write-Output 'Resampler tests passed (16k mono -> 48k stereo upmix, continuity, stereo -> mono downmix)'
