import unittest

from PIL import Image, ImageDraw

from gen_diagrams import N, WHITE, box_of, draw_node


class ProgressTest(unittest.TestCase):
    def test_filled_and_remaining_track(self):
        node = N("work", 0, 0)
        left, _, right, bottom = box_of(node)
        for fraction in (0.25, 0.5, 0.75, 1.0):
            image = Image.new("RGB", (right + 1, bottom + 1))
            draw_node(ImageDraw.Draw(image), node, "running", fraction, True)
            for sample in (0.125, 0.375, 0.625, 0.875):
                x = left + 18 + round((right - left - 36) * sample)
                self.assertEqual(image.getpixel((x, bottom - 13)) == WHITE, sample < fraction)

    def test_empty_full_and_out_of_range(self):
        node = N("work", 0, 0)
        left, _, right, bottom = box_of(node)
        for fraction, boundary in ((-0.5, 0), (1.5, 1)):
            def render(value):
                image = Image.new("RGB", (right + 50, bottom + 1))
                draw_node(ImageDraw.Draw(image), node, "running", value, True)
                return image.tobytes()

            self.assertEqual(render(fraction), render(boundary))
